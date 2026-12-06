"""AWS Lambda consumer for NekoBet sale events (infra/cloudformation/sale-events.yaml).

EventBridge routes SaleConfirmed and SaleRefunded events to an SQS queue; this function reads them in batches
and keeps a per-point-of-sale daily ledger in DynamoDB for accounting and reconciliation.

Each event is applied exactly once, even though SQS delivers at least once: a single DynamoDB transaction both
records the event id (with a condition that it was never seen) and adds the amount to the day's totals. A
redelivered event fails the condition and is skipped as a duplicate instead of being counted twice. Records that
fail for any other reason are returned in batchItemFailures, so SQS retries only those and, after five attempts,
moves them to the dead-letter queue, without blocking the rest of the batch.

Event detail (EventBridge "detail"):
    {"saleId": "<uuid>", "posId": 1, "amount": 5000, "status": "CONFIRMED" | "REFUNDED",
     "occurredAt": "2026-12-06T15:04:05Z"}
"""
from __future__ import annotations

import json
import logging
import os
import re
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Protocol

logger = logging.getLogger()
logger.setLevel(logging.INFO)

DETAIL_TYPES = {"SaleConfirmed": "CONFIRMED", "SaleRefunded": "REFUNDED"}
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
MAX_AMOUNT = 10_000_000  # COP; the API never accepts a single sale above this


class InvalidEvent(ValueError):
    """The event can never be processed (bad shape or values); retrying will not help."""


class DynamoDB(Protocol):
    def transact_write_items(self, **kwargs: Any) -> Any: ...


@dataclass(frozen=True)
class SaleEvent:
    event_id: str
    detail_type: str
    sale_id: str
    pos_id: int
    amount: int
    occurred_at: datetime

    @property
    def business_day(self) -> str:
        # The network operates in Colombia (UTC-5, no daylight saving): a sale at 23:30 local is that day's sale.
        return datetime.fromtimestamp(self.occurred_at.timestamp() - 5 * 3600, tz=UTC).date().isoformat()


def parse(record_body: str) -> SaleEvent:
    try:
        envelope = json.loads(record_body)
        detail = envelope["detail"]
        detail_type = envelope["detail-type"]
        event_id = envelope["id"]
    except (json.JSONDecodeError, KeyError, TypeError) as error:
        raise InvalidEvent(f"not an EventBridge sale event: {error}") from error

    if detail_type not in DETAIL_TYPES:
        raise InvalidEvent(f"unexpected detail-type {detail_type!r}")
    if detail.get("status") != DETAIL_TYPES[detail_type]:
        raise InvalidEvent(f"{detail_type} with status {detail.get('status')!r}")
    if not isinstance(detail.get("saleId"), str) or not UUID.match(detail["saleId"]):
        raise InvalidEvent("saleId must be a lowercase UUID")
    pos_id, amount = detail.get("posId"), detail.get("amount")
    if not isinstance(pos_id, int) or isinstance(pos_id, bool) or pos_id <= 0:
        raise InvalidEvent("posId must be a positive integer")
    if not isinstance(amount, int) or isinstance(amount, bool) or not 0 < amount <= MAX_AMOUNT:
        raise InvalidEvent(f"amount must be an integer between 1 and {MAX_AMOUNT}")
    try:
        occurred_at = datetime.fromisoformat(detail["occurredAt"])
    except (KeyError, TypeError, ValueError) as error:
        raise InvalidEvent("occurredAt must be an ISO 8601 timestamp") from error
    if occurred_at.tzinfo is None:
        raise InvalidEvent("occurredAt must include a time zone")
    return SaleEvent(event_id, detail_type, detail["saleId"], pos_id, amount, occurred_at)


def transaction(event: SaleEvent, table: str) -> list[dict[str, Any]]:
    """Record the event once and move the day's totals, atomically."""
    confirmed = event.detail_type == "SaleConfirmed"
    return [
        {"Put": {
            "TableName": table,
            "Item": {
                "pk": {"S": f"EVENT#{event.event_id}"},
                "sk": {"S": "EVENT"},
                "saleId": {"S": event.sale_id},
                "type": {"S": event.detail_type},
                "amount": {"N": str(event.amount)},
                "occurredAt": {"S": event.occurred_at.isoformat()},
            },
            "ConditionExpression": "attribute_not_exists(pk)",
        }},
        {"Update": {
            "TableName": table,
            "Key": {"pk": {"S": f"POS#{event.pos_id}"}, "sk": {"S": f"DAY#{event.business_day}"}},
            "UpdateExpression": "ADD #count :one, #amount :amount",
            "ExpressionAttributeNames": {
                "#count": "confirmedCount" if confirmed else "refundedCount",
                "#amount": "confirmedAmount" if confirmed else "refundedAmount",
            },
            "ExpressionAttributeValues": {":one": {"N": "1"}, ":amount": {"N": str(event.amount)}},
        }},
    ]


def _is_duplicate(error: Exception) -> bool:
    """True when the transaction was cancelled only because the event id was already recorded."""
    response = getattr(error, "response", None) or {}
    if response.get("Error", {}).get("Code") != "TransactionCanceledException":
        return False
    reasons = [r.get("Code") for r in response.get("CancellationReasons", [])]
    return bool(reasons) and reasons[0] == "ConditionalCheckFailed" and all(r in (None, "None") for r in reasons[1:])


def process(records: list[dict[str, Any]], client: DynamoDB, table: str) -> dict[str, list[dict[str, str]]]:
    failures: list[dict[str, str]] = []
    for record in records:
        message_id = record["messageId"]
        try:
            event = parse(record["body"])
        except InvalidEvent as error:
            # Poison message: let SQS retry it to the dead-letter queue, where someone can look at it.
            logger.error(json.dumps({"messageId": message_id, "result": "invalid", "reason": str(error)}))
            failures.append({"itemIdentifier": message_id})
            continue
        try:
            client.transact_write_items(TransactItems=transaction(event, table))
            result = "applied"
        except Exception as error:  # botocore.exceptions.ClientError in AWS
            if not _is_duplicate(error):
                logger.exception(json.dumps({"messageId": message_id, "eventId": event.event_id, "result": "error"}))
                failures.append({"itemIdentifier": message_id})
                continue
            result = "duplicate"
        logger.info(json.dumps({"messageId": message_id, "eventId": event.event_id, "saleId": event.sale_id,
                                "type": event.detail_type, "result": result}))
    return {"batchItemFailures": failures}


_client: DynamoDB | None = None


def lambda_handler(event: dict[str, Any], context: Any) -> dict[str, list[dict[str, str]]]:
    global _client
    if _client is None:
        import boto3  # available in the Lambda runtime; imported lazily so tests need no AWS SDK

        _client = boto3.client("dynamodb")
    return process(event.get("Records", []), _client, os.environ["LEDGER_TABLE"])

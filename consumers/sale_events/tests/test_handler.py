"""Exactly-once ledger updates, poison messages and partial batch failures, with a fake DynamoDB."""
import json
from datetime import UTC, datetime

import pytest

from handler import InvalidEvent, SaleEvent, parse, process, transaction

SALE_ID = "3f1c2b9e-8d4a-4c6b-9a1e-2f7d5c3b1a00"


def body(event_id="evt-1", detail_type="SaleConfirmed", **detail):
    payload = {"saleId": SALE_ID, "posId": 1, "amount": 5000, "status": "CONFIRMED",
               "occurredAt": "2026-12-06T15:04:05Z"}
    if detail_type == "SaleRefunded":
        payload["status"] = "REFUNDED"
    payload.update(detail)
    return json.dumps({"id": event_id, "detail-type": detail_type, "source": "nekobet.sales", "detail": payload})


def record(message_id, event_body):
    return {"messageId": message_id, "body": event_body}


class CancelledError(Exception):
    def __init__(self, *reasons):
        super().__init__("TransactionCanceledException")
        self.response = {"Error": {"Code": "TransactionCanceledException"},
                         "CancellationReasons": [{"Code": r} for r in reasons]}


class FakeDynamoDB:
    """Applies the two-item transaction like DynamoDB: all or nothing, with the put's condition."""

    def __init__(self, fail_with=None):
        self.events: set[str] = set()
        self.days: dict[tuple[str, str], dict[str, int]] = {}
        self.fail_with = fail_with

    def transact_write_items(self, TransactItems):
        if self.fail_with:
            raise self.fail_with
        put, update = TransactItems[0]["Put"], TransactItems[1]["Update"]
        event_key = put["Item"]["pk"]["S"]
        if event_key in self.events:
            raise CancelledError("ConditionalCheckFailed", "None")
        self.events.add(event_key)
        key = (update["Key"]["pk"]["S"], update["Key"]["sk"]["S"])
        day = self.days.setdefault(key, {})
        names, values = update["ExpressionAttributeNames"], update["ExpressionAttributeValues"]
        day[names["#count"]] = day.get(names["#count"], 0) + int(values[":one"]["N"])
        day[names["#amount"]] = day.get(names["#amount"], 0) + int(values[":amount"]["N"])


def test_confirmed_sale_is_added_to_the_day():
    db = FakeDynamoDB()
    assert process([record("m1", body())], db, "ledger") == {"batchItemFailures": []}
    assert db.days[("POS#1", "DAY#2026-12-06")] == {"confirmedCount": 1, "confirmedAmount": 5000}


def test_redelivered_event_is_counted_once():
    db = FakeDynamoDB()
    result = process([record("m1", body()), record("m2", body()), record("m3", body())], db, "ledger")
    assert result == {"batchItemFailures": []}  # duplicates are success, not retries
    assert db.days[("POS#1", "DAY#2026-12-06")]["confirmedCount"] == 1


def test_refund_goes_to_its_own_totals():
    db = FakeDynamoDB()
    process([record("m1", body("evt-1")), record("m2", body("evt-2", "SaleRefunded"))], db, "ledger")
    assert db.days[("POS#1", "DAY#2026-12-06")] == {
        "confirmedCount": 1, "confirmedAmount": 5000, "refundedCount": 1, "refundedAmount": 5000}


def test_late_night_sale_belongs_to_the_colombian_business_day():
    event = parse(body(occurredAt="2026-12-07T04:30:00Z"))  # 23:30 on 6 December in Bogotá
    assert event.business_day == "2026-12-06"


def test_only_the_bad_record_is_retried():
    db = FakeDynamoDB()
    result = process([record("m1", body("evt-1")), record("m2", "{not json"), record("m3", body("evt-3"))], db, "ledger")
    assert result == {"batchItemFailures": [{"itemIdentifier": "m2"}]}
    assert db.days[("POS#1", "DAY#2026-12-06")]["confirmedCount"] == 2


def test_throttling_is_retried_not_treated_as_duplicate():
    throttled = CancelledError("ThrottlingError", "None")
    db = FakeDynamoDB(fail_with=throttled)
    assert process([record("m1", body())], db, "ledger") == {"batchItemFailures": [{"itemIdentifier": "m1"}]}


def test_any_other_aws_error_is_retried():
    db = FakeDynamoDB(fail_with=RuntimeError("network down"))
    assert process([record("m1", body())], db, "ledger") == {"batchItemFailures": [{"itemIdentifier": "m1"}]}


@pytest.mark.parametrize("change, message", [
    ({"amount": 0}, "amount"),
    ({"amount": 10_000_001}, "amount"),
    ({"amount": True}, "amount"),
    ({"amount": "5000"}, "amount"),
    ({"posId": -1}, "posId"),
    ({"saleId": "not-a-uuid"}, "saleId"),
    ({"status": "REFUNDED"}, "status"),
    ({"occurredAt": "yesterday"}, "occurredAt"),
    ({"occurredAt": "2026-12-06T15:04:05"}, "time zone"),
])
def test_rejects_invalid_details(change, message):
    with pytest.raises(InvalidEvent, match=message):
        parse(body(**change))


def test_rejects_unknown_event_types():
    with pytest.raises(InvalidEvent, match="detail-type"):
        parse(body(detail_type="SaleDeleted"))


def test_transaction_guards_the_event_and_updates_the_day():
    event = SaleEvent("evt-9", "SaleConfirmed", SALE_ID, 7, 2000, datetime(2026, 12, 6, 15, tzinfo=UTC))
    put, update = transaction(event, "ledger")
    assert put["Put"]["ConditionExpression"] == "attribute_not_exists(pk)"
    assert update["Update"]["Key"] == {"pk": {"S": "POS#7"}, "sk": {"S": "DAY#2026-12-06"}}

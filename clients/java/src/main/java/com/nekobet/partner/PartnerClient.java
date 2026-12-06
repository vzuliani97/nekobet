package com.nekobet.partner;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.util.UUID;

/**
 * Minimal client for the NekoBet partner API: every request carries {@code X-Api-Key}, {@code X-Timestamp} and
 * {@code X-Signature}; every sale carries a fresh {@code Idempotency-Key}, which is part of the signature.
 */
public final class PartnerClient {

    private final URI baseUrl;
    private final String apiKey;
    private final PartnerSigner signer;
    private final HttpClient http;
    private final Clock clock;

    public PartnerClient(URI baseUrl, String apiKey, String secret) {
        this(baseUrl, apiKey, secret, HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build(), Clock.systemUTC());
    }

    PartnerClient(URI baseUrl, String apiKey, String secret, HttpClient http, Clock clock) {
        this.baseUrl = baseUrl;
        this.apiKey = apiKey;
        this.signer = new PartnerSigner(secret);
        this.http = http;
        this.clock = clock;
    }

    /** GET /api/partner/v1/balance */
    public HttpResponse<String> balance() throws IOException, InterruptedException {
        return send("GET", "/api/partner/v1/balance", null, null);
    }

    /** POST /api/partner/v1/sales with a new idempotency key. Retrying with the same key returns the original sale. */
    public HttpResponse<String> sell(int productId, long amount, String destination, String idempotencyKey)
            throws IOException, InterruptedException {
        String body = String.format("{\"productId\":%d,\"amount\":%d,\"destination\":\"%s\"}",
                productId, amount, destination.replace("\\", "\\\\").replace("\"", "\\\""));
        return send("POST", "/api/partner/v1/sales", body, idempotencyKey);
    }

    public HttpResponse<String> sell(int productId, long amount, String destination) throws IOException, InterruptedException {
        return sell(productId, amount, destination, UUID.randomUUID().toString());
    }

    private HttpResponse<String> send(String method, String path, String body, String idempotencyKey)
            throws IOException, InterruptedException {
        byte[] raw = body == null ? new byte[0] : body.getBytes(StandardCharsets.UTF_8);
        String timestamp = Long.toString(clock.instant().getEpochSecond());
        String signature = signer.sign(timestamp, method, path, raw, idempotencyKey);

        HttpRequest.Builder request = HttpRequest.newBuilder(baseUrl.resolve(path))
                .timeout(Duration.ofSeconds(10))
                .header("X-Api-Key", apiKey)
                .header("X-Timestamp", timestamp)
                .header("X-Signature", signature);
        if (body == null) {
            request.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            request.header("Content-Type", "application/json")
                    .header("Idempotency-Key", idempotencyKey)
                    .method(method, HttpRequest.BodyPublishers.ofByteArray(raw));
        }
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }
}

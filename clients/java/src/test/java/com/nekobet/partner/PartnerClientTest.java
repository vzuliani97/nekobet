package com.nekobet.partner;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

/** Runs the client against a local HTTP server that verifies requests the way the API does. */
public class PartnerClientTest {

    private static final String SECRET = "client-test-secret-0001";
    private static final Clock FIXED = Clock.fixed(Instant.ofEpochSecond(1_761_600_000L), ZoneOffset.UTC);

    private HttpServer server;
    private final AtomicReference<String> verdict = new AtomicReference<>();
    private final AtomicReference<String> idempotencyKey = new AtomicReference<>();
    private PartnerClient client;

    @Before
    public void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/partner/v1/", exchange -> {
            byte[] body = exchange.getRequestBody().readAllBytes();
            String key = exchange.getRequestHeaders().getFirst("Idempotency-Key");
            String expected = new PartnerSigner(SECRET).sign(
                    exchange.getRequestHeaders().getFirst("X-Timestamp"),
                    exchange.getRequestMethod(),
                    exchange.getRequestURI().toString(),
                    body,
                    key);
            boolean ok = expected.equals(exchange.getRequestHeaders().getFirst("X-Signature"))
                    && "pk_test".equals(exchange.getRequestHeaders().getFirst("X-Api-Key"))
                    && "1761600000".equals(exchange.getRequestHeaders().getFirst("X-Timestamp"));
            verdict.set(ok ? "valid" : "invalid");
            idempotencyKey.set(key);
            byte[] reply = (ok ? "{\"ok\":true}" : "{\"ok\":false}").getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(ok ? 200 : 401, reply.length);
            exchange.getResponseBody().write(reply);
            exchange.close();
        });
        server.start();
        URI base = URI.create("http://127.0.0.1:" + server.getAddress().getPort());
        client = new PartnerClient(base, "pk_test", SECRET, HttpClient.newHttpClient(), FIXED);
    }

    @After
    public void stopServer() {
        server.stop(0);
    }

    @Test
    public void signsRequestsWithoutABody() throws Exception {
        assertEquals(200, client.balance().statusCode());
        assertEquals("valid", verdict.get());
        assertNull("GET requests carry no idempotency key", idempotencyKey.get());
    }

    @Test
    public void signsSalesIncludingTheBodyAndIdempotencyKey() throws Exception {
        assertEquals(200, client.sell(1, 5000, "3001234567", "partner-key-0001").statusCode());
        assertEquals("valid", verdict.get());
        assertEquals("partner-key-0001", idempotencyKey.get());
    }

    @Test
    public void generatesAFreshIdempotencyKeyPerSale() throws Exception {
        client.sell(1, 5000, "3001234567");
        String first = idempotencyKey.get();
        client.sell(1, 5000, "3001234567");
        assertTrue(first != null && !first.equals(idempotencyKey.get()));
        assertEquals("valid", verdict.get());
    }

    @Test
    public void escapesQuotesInTheDestination() throws Exception {
        assertEquals(200, client.sell(3, 20000, "cliente\"@correo.co", "partner-key-0002").statusCode());
        assertEquals("valid", verdict.get());
    }
}

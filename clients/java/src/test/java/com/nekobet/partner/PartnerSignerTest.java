package com.nekobet.partner;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class PartnerSignerTest {

    /** The same file the API's own unit test checks (backend/test/unit/signature-vectors.spec.ts). */
    private static final Path VECTORS = Path.of("../../backend/test/contracts/partner-signature-vectors.json");

    @Test
    @SuppressWarnings("unchecked")
    public void matchesEveryVectorOfTheApiContract() throws Exception {
        Map<String, Object> contract = (Map<String, Object>) MiniJson.parse(Files.readString(VECTORS, StandardCharsets.UTF_8));
        PartnerSigner signer = new PartnerSigner((String) contract.get("secret"));
        List<Object> vectors = (List<Object>) contract.get("vectors");
        assertTrue("the contract must contain vectors", vectors.size() >= 4);

        for (Object item : vectors) {
            Map<String, Object> v = (Map<String, Object>) item;
            byte[] body = ((String) v.get("body")).getBytes(StandardCharsets.UTF_8);
            String stringToSign = PartnerSigner.stringToSign(
                    (String) v.get("timestamp"), (String) v.get("method"), (String) v.get("path"), body, (String) v.get("idempotencyKey"));

            assertEquals(v.get("name") + ": string to sign", v.get("stringToSign"), stringToSign);
            assertEquals(v.get("name") + ": signature", v.get("signature"), signer.sign(stringToSign));
        }
    }

    @Test
    public void emptyBodyHashesToTheSha256OfNothing() {
        assertEquals("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", PartnerSigner.sha256Hex(new byte[0]));
    }

    @Test
    public void tamperedBodyOrNewIdempotencyKeyChangesTheSignature() {
        PartnerSigner signer = new PartnerSigner("unit-test-secret-value");
        byte[] body = "{\"amount\":5000}".getBytes(StandardCharsets.UTF_8);
        String original = signer.sign("1761600000", "POST", "/s", body, "key-0001");

        assertNotEquals(original, signer.sign("1761600000", "POST", "/s", "{\"amount\":50000}".getBytes(StandardCharsets.UTF_8), "key-0001"));
        assertNotEquals(original, signer.sign("1761600000", "POST", "/s", body, "key-0002"));
        assertNotEquals(original, new PartnerSigner("another-secret-value").sign("1761600000", "POST", "/s", body, "key-0001"));
    }

    @Test
    public void rejectsShortSecrets() {
        assertThrows(IllegalArgumentException.class, () -> new PartnerSigner("too-short"));
    }
}

package com.nekobet.partner;

import java.nio.charset.StandardCharsets;
import java.security.InvalidKeyException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Signs partner API requests exactly like the API verifies them (backend/src/partner/signature.ts).
 *
 * <p>The signed text is {@code <unix seconds>\n<METHOD>\n<path with query>\n<sha256 hex of the body>\n<Idempotency-Key or empty>}
 * and the signature is its HMAC-SHA256 with the partner's secret, in lowercase hex. Signing the body hash and the
 * idempotency key means a tampered body, or a captured sale replayed under a new key, is rejected.
 */
public final class PartnerSigner {

    private static final HexFormat HEX = HexFormat.of();

    private final SecretKeySpec key;

    public PartnerSigner(String secret) {
        if (secret == null || secret.length() < 16) {
            throw new IllegalArgumentException("partner secret must be at least 16 characters");
        }
        this.key = new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256");
    }

    public static String sha256Hex(byte[] data) {
        try {
            return HEX.formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by every Java platform", e);
        }
    }

    public static String stringToSign(String timestamp, String method, String path, byte[] body, String idempotencyKey) {
        return String.join("\n",
                timestamp,
                method.toUpperCase(Locale.ROOT),
                path,
                sha256Hex(body),
                idempotencyKey == null ? "" : idempotencyKey);
    }

    public String sign(String stringToSign) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(key);
            return HEX.formatHex(mac.doFinal(stringToSign.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException | InvalidKeyException e) {
            throw new IllegalStateException("HmacSHA256 is required by every Java platform", e);
        }
    }

    public String sign(String timestamp, String method, String path, byte[] body, String idempotencyKey) {
        return sign(stringToSign(timestamp, method, path, body, idempotencyKey));
    }
}

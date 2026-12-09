package app.gridwatch.monitor;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Keeps the Pionex API key/secret for the background job, encrypted with an AES key that lives in
 * the Android Keystore (it never leaves the secure hardware and can't be exported or backed up).
 * Only this app can read it. Signing out clears it.
 */
public final class KeyVault {

    private static final String ALIAS = "gridwatch_bg_key";
    private static final String PREFS = "gridwatch_vault";

    private KeyVault() {}

    private static SecretKey aesKey() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return (SecretKey) ks.getKey(ALIAS, null);
        KeyGenerator gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        gen.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return gen.generateKey();
    }

    private static String encrypt(String plain) throws Exception {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, aesKey());
        byte[] iv = c.getIV();
        byte[] ct = c.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        return Base64.encodeToString(iv, Base64.NO_WRAP) + ":" + Base64.encodeToString(ct, Base64.NO_WRAP);
    }

    private static String decrypt(String stored) throws Exception {
        String[] parts = stored.split(":", 2);
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.DECRYPT_MODE, aesKey(), new GCMParameterSpec(128, Base64.decode(parts[0], Base64.NO_WRAP)));
        return new String(c.doFinal(Base64.decode(parts[1], Base64.NO_WRAP)), StandardCharsets.UTF_8);
    }

    private static SharedPreferences prefs(Context ctx) {
        return ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    public static void save(Context ctx, String key, String secret) throws Exception {
        prefs(ctx).edit().putString("key", encrypt(key)).putString("secret", encrypt(secret)).apply();
    }

    /** {key, secret}, or null when none is stored (or the Keystore key was reset). */
    public static String[] load(Context ctx) {
        SharedPreferences p = prefs(ctx);
        String k = p.getString("key", null);
        String s = p.getString("secret", null);
        if (k == null || s == null) return null;
        try {
            return new String[] {decrypt(k), decrypt(s)};
        } catch (Exception e) {
            clear(ctx);
            return null;
        }
    }

    public static boolean has(Context ctx) {
        return prefs(ctx).contains("key");
    }

    public static void clear(Context ctx) {
        prefs(ctx).edit().clear().apply();
    }
}

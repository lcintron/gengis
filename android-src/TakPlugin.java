package com.luiscintron.gengis;

/* GenGIS Android app - the live link to a TAK server (js/tak.js, through js/native.js). The Android counterpart of the
 * desktop app's electron/tak.js, with the same calls, the same replies, the same close codes and the same limits:
 * - the certificates are picked, read and kept here. The page only ever receives a summary of them (subject, issuer,
 *   expiry, SHA-256 fingerprint): never a path, a file name, file bytes, a password or a raw error message. The client
 *   .p12 and the password it was opened with are kept under an AES-GCM key in Android's keystore (its own alias, as
 *   CloudPlugin does); where that fails they are kept in memory only, until the app closes. The CA certificates and
 *   the fingerprints the user confirmed are public, and are kept in clear.
 * - TLS 1.2 and up, client certificate, and a trust manager holding the user's CA alone. Validation is never switched
 *   off. A server certificate whose name does not match (the normal case: TAK Server's own script puts one name in it)
 *   stops the connection with NAME_MISMATCH until the user has confirmed its fingerprint in the dialog below; the
 *   chain must still lead to the user's CA, and a confirmed fingerprint that later changes stops it again.
 * - receive: whole XML events, framed on the bytes, handed to the page in batches. Nothing is answered: the server's
 *   protocol offer goes to the page like any other event and is ignored there.
 * - send: one event at a time, written here from the values the page passes, rate-limited. The page cannot write XML.
 * - the link is closed when the app leaves the foreground (BACKGROUND) and never reopened from here: the page
 *   reconnects when it is visible again.
 * Added to the generated project by scripts/android-prepare.js. */

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import androidx.activity.result.ActivityResult;
import androidx.appcompat.app.AlertDialog;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.PortUnreachableException;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.CertificateExpiredException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SNIServerName;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManagerFactory;

@CapacitorPlugin(name = "GenGISTak")
public class TakPlugin extends Plugin {

    /* ---------- the limits: the same numbers as electron/tak.js ---------- */
    private static final int CONNECT_TIMEOUT = 15000;      // ms, for the connection and the handshake together
    private static final int MAX_EVENT = 262144;           // a received event; a larger one is dropped and counted
    private static final int BATCH_MS = 100;               // how often events go to the page
    private static final int MAX_PENDING_BYTES = 4 << 20;  // held for a page that is not keeping up: oldest dropped
    private static final int MAX_PENDING_EVENTS = 4000;
    private static final int MAX_SEND = 131072;            // a sent event, serialized
    private static final double RATE = 20, BURST = 40;     // sends per second, and the burst allowed
    private static final int MAX_BACKLOG = 1 << 20;        // bytes waiting to be written: over it, "busy"
    private static final int MAX_DETAIL_NODES = 3000, MAX_DETAIL_DEPTH = 8, MAX_VALUE = 4096;
    private static final int PKG_ENTRIES = 64;             // a connection package
    private static final int PKG_ENTRY = 1 << 20, PKG_TOTAL = 4 << 20;
    private static final int MAX_CERT = 1 << 20;           // a certificate file
    private static final long HELD_MS = 5 * 60 * 1000;     // how long bytes wait for their password
    private static final int PING_MS = 30000;              // the keepalive ping, while it is switched on
    private static final int MAX_UID = 128, MAX_PASSWORD = 256, MAX_NAME = 64;
    private static final long MAX_SAFE = 9007199254740991L; // the page counts its tokens up in a JavaScript number

    private static final String PREFS = "gengis_tak";
    private static final String KEY_ALIAS = "gengis-tak";
    private static final String DEFAULT_PASSWORD = "atakatak";  // TAK's own documented default, tried before asking
    private static final String DEFAULT_HOW = "h-g-i-g-o";

    private static final Pattern HOSTNAME = Pattern.compile(
        "^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$", Pattern.CASE_INSENSITIVE);
    private static final Pattern IPV4 = Pattern.compile(
        "^(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$");
    private static final Pattern UID_OK = Pattern.compile("^[^\\p{Cntrl}]{1,128}$");
    private static final Pattern HOW_OK = Pattern.compile("^[a-z](-[a-z0-9]{1,4}){1,5}$");
    private static final Pattern NODE_NAME = Pattern.compile("^[A-Za-z_][A-Za-z0-9_.-]{0,63}$");
    private static final Pattern[] TYPES = {
        Pattern.compile("^a-[a-z.]-[A-Za-z0-9-]{1,60}$"),
        Pattern.compile("^b-m-[pr](-[A-Za-z0-9]+){0,5}$"),
        Pattern.compile("^u-d-[a-z]+(-[a-z]+){0,2}$")
    };
    // the TLS alerts a server sends about the client's own certificate (never logged, never passed on)
    private static final String[] CLIENT_ALERTS = { "bad_certificate", "unsupported_certificate", "certificate_revoked",
        "certificate_expired", "certificate_unknown", "unknown_ca", "certificate_required", "access_denied", "no_certificate" };

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();   // picking, reading and keeping files
    private final SecureRandom random = new SecureRandom();

    // what is stored, read once and then held here (the client's bytes and password only in this process)
    private boolean loaded;
    private byte[] clientP12;
    private String clientPassword = "";
    private JSObject clientSummary;
    private boolean clientOnDisk;
    private List<X509Certificate> caCerts = new ArrayList<>();
    private final Map<String, String> pins = new HashMap<>();                 // "host:port" -> SHA-256 fingerprint

    private volatile Link link;                                               // the one link of this app
    private Held held;                                                        // bytes waiting for their password
    private final Map<String, JSObject> refused = new HashMap<>();            // "host:port" -> the peer last refused
    private AlertDialog pinDialog;                                            // open dialog, closed with the plugin
    private PluginCall pinCall;

    /* A certificate file whose password the user still has to give: kept in memory for five minutes, bytes only. */
    private static final class Held {
        final String kind; final byte[] bytes; final long at;
        Held(String kind, byte[] bytes, long at) { this.kind = kind; this.bytes = bytes; this.at = at; }
    }

    /* One connection. Everything about it lives here, so that a link replaced part way through its handshake, or
     * closed while an event is being written, touches nothing of the next one. */
    private static final class Link {
        final long token; final String host; final int port; final String pingUid;
        volatile SSLSocket sock;
        volatile OutputStream out;
        final AtomicBoolean closed = new AtomicBoolean(false);
        final AtomicInteger queued = new AtomicInteger();                     // bytes waiting to be written
        final ExecutorService writer = Executors.newSingleThreadExecutor();
        final ArrayDeque<String> pending = new ArrayDeque<>();                // events waiting for the next batch
        final ArrayDeque<Integer> sizes = new ArrayDeque<>();                 // and what each of them weighs
        int pendingBytes, dropped;                                            // guarded by pending
        boolean flushing;                                                     // a batch is already on the handler
        double tokens = BURST; long tokensAt = System.currentTimeMillis();    // the send rate, guarded by this Link
        boolean ping; Runnable pinger;
        Link(long token, String host, int port, String pingUid) {
            this.token = token; this.host = host; this.port = port; this.pingUid = pingUid;
        }
    }

    /* An answer the page gets a fixed code for: the message never leaves this file. */
    private static final class Refused extends Exception {
        final String code;
        Refused(String code) { super(code); this.code = code; }
    }

    /* ---------- the page's calls (js/native.js: MB.native.tak) ---------- */

    @PluginMethod
    public void state(PluginCall call) {
        io.execute(() -> { ensureLoaded(); call.resolve(stateObject()); });
    }

    // A connection package as an administrator makes it for ATAK: config.pref and the two .p12 files beside it.
    @PluginMethod
    public void importPackage(PluginCall call) {
        pick(call);
    }

    // kind: "client" (a .p12 with a key) or "ca" (a truststore .p12, or certificates as PEM or DER).
    @PluginMethod
    public void pickCert(PluginCall call) {
        String kind = call.getString("kind", "");
        if (!"client".equals(kind) && !"ca".equals(kind)) { fail(call, "bad_request"); return; }
        pick(call);
    }

    @PluginMethod
    public void unlockCert(PluginCall call) {
        String kind = call.getString("kind", "");
        String password = call.getString("password", "");
        if ((!"client".equals(kind) && !"ca".equals(kind)) || password == null || password.length() > MAX_PASSWORD) {
            fail(call, "bad_request");
            return;
        }
        io.execute(() -> {
            ensureLoaded();
            Held h = held;
            if (h == null || !h.kind.equals(kind) || System.currentTimeMillis() - h.at > HELD_MS) { held = null; fail(call, "bad_file"); return; }
            try {
                if ("client".equals(kind)) takeClient(h.bytes, password); else takeCa(h.bytes, password);
                held = null;
                ok(call, stateObject());
            } catch (Refused e) {
                fail(call, e.code);
            }
        });
    }

    @PluginMethod
    public void forget(PluginCall call) {
        close(link, "CLOSED", null);
        io.execute(() -> {
            ensureLoaded();
            clientP12 = null; clientPassword = ""; clientSummary = null; clientOnDisk = false;
            caCerts = new ArrayList<>();
            synchronized (pins) { pins.clear(); }
            held = null;
            synchronized (refused) { refused.clear(); }
            prefs().edit().clear().apply();
            JSObject o = new JSObject();
            o.put("ok", true);
            call.resolve(o);
        });
    }

    @PluginMethod
    public void connect(PluginCall call) {
        Double t = call.getDouble("token");
        Integer port = call.getInt("port");
        String host = call.getString("host", "");
        if (!okToken(t) || port == null || port < 1 || port > 65535 || host == null || host.isEmpty()
            || !(isIp(host) || HOSTNAME.matcher(host).matches())) {
            fail(call, "bad_request");
            return;
        }
        final long token = (long) (double) t;
        final Link l = new Link(token, host, port, hex(16) + "-ping");
        close(link, null, null);   // one link per app: the one it replaces reports nothing
        link = l;
        ok(call);
        io.execute(() -> {
            ensureLoaded();
            if (l.closed.get()) return;
            if (clientP12 == null || clientSummary == null || caCerts.isEmpty()) { close(l, "NO_CERT", null); return; }
            if (clientSummary.optLong("validTo", 0) <= System.currentTimeMillis()) { close(l, "CLIENT_CERT_EXPIRED", null); return; }
            SSLContext ctx;
            try { ctx = context(); } catch (Exception e) { close(l, "NO_CERT", null); return; }
            Thread thread = new Thread(() -> run(l, ctx), "gengis-tak");
            thread.setDaemon(true);
            thread.start();
        });
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        Double t = call.getDouble("token");
        Link l = link;
        if (l != null && okToken(t) && l.token == (long) (double) t) close(l, "CLOSED", null);
        call.resolve();
    }

    // The server certificate seen at the last refused handshake for that address, shown for the user to compare.
    @PluginMethod
    public void confirmPin(PluginCall call) {
        String host = call.getString("host", "");
        Integer port = call.getInt("port");
        if (host == null || host.isEmpty() || port == null || port < 1 || port > 65535) { fail(call, "bad_request"); return; }
        final String at = host + ":" + port;
        final JSObject peer;
        synchronized (refused) { peer = refused.get(at); }
        if (peer == null) { fail(call, "nothing_to_confirm"); return; }
        final String pinned;
        synchronized (pins) { pinned = pins.get(at); }
        main.post(() -> askPin(call, at, peer, pinned));
    }

    @PluginMethod
    public void send(PluginCall call) {
        Link l = link;
        Double t = call.getDouble("token");
        if (l == null || !okToken(t) || l.token != (long) (double) t || l.closed.get() || l.out == null) { fail(call, "closed"); return; }
        JSObject wire = call.getObject("wire");
        byte[] bytes;
        try { bytes = event(wire, System.currentTimeMillis()).getBytes(StandardCharsets.UTF_8); }
        catch (Refused e) { fail(call, e.code); return; }
        if (bytes.length > MAX_SEND) { fail(call, "too_large"); return; }
        if (!allow(l)) { fail(call, "rate"); return; }
        if (l.queued.get() + bytes.length > MAX_BACKLOG) { fail(call, "busy"); return; }
        write(l, bytes);
        ok(call);
    }

    // The keepalive switch: off on every new connection until the page sets it.
    @PluginMethod
    public void ping(PluginCall call) {
        Link l = link;
        Double t = call.getDouble("token");
        boolean on = Boolean.TRUE.equals(call.getBoolean("on", false));
        if (l != null && okToken(t) && l.token == (long) (double) t) main.post(() -> pinging(l, on));
        ok(call);
    }

    /* ---------- the file picker (the app goes to the background while it is open) ---------- */

    // No type filter: Android greys out every file whose type it does not know, and it calls a .p12 or a .zip
    // "octet-stream" as readily as anything else (js/native.js drops such filters for the same reason). What was
    // picked is checked by its content here.
    private void pick(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try { startActivityForResult(call, intent, "picked"); }
        catch (Exception e) { fail(call, "bad_request"); }
    }

    // The picker's answer. The call is null when the activity was re-created while it was open and Capacitor could
    // not bring the call back; there is nothing to answer then, and the page asks again.
    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result == null || result.getData() == null ? null : result.getData().getData();
        if (uri == null) { canceled(call); return; }
        final boolean isPackage = "importPackage".equals(call.getMethodName());
        final String kind = call.getString("kind", "");
        io.execute(() -> {
            ensureLoaded();
            byte[] bytes;
            try { bytes = read(uri, isPackage ? PKG_TOTAL : MAX_CERT); }
            catch (Refused e) { fail(call, e.code); return; }
            catch (Exception e) { fail(call, "bad_file"); return; }
            try {
                if (isPackage) { call.resolve(readPackage(bytes)); return; }
                if ("client".equals(kind)) takeClient(bytes, null); else takeCa(bytes, null);
                held = null;
                ok(call, stateObject());
            } catch (Refused e) {
                if (!isPackage && "need_password".equals(e.code)) {
                    held = new Held(kind, bytes, System.currentTimeMillis());
                    JSObject o = new JSObject();
                    o.put("needPassword", true);
                    call.resolve(o);
                    return;
                }
                fail(call, e.code);
            }
        });
    }

    // The bytes of a file the user picked, up to a limit; one byte more and it is refused.
    private byte[] read(Uri uri, int max) throws IOException, Refused {
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) throw new Refused("bad_file");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) {
                if (out.size() + n > max) throw new Refused("too_large");
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        }
    }

    /* ---------- the connection package: config.pref and the two .p12 files beside it ---------- */

    private JSObject readPackage(byte[] zip) throws Refused {
        Map<String, byte[]> entries = unzip(zip);
        byte[] pref = null;
        for (Map.Entry<String, byte[]> e : entries.entrySet()) {
            if (base(e.getKey()).equalsIgnoreCase("config.pref")) { pref = e.getValue(); break; }
        }
        if (pref == null) throw new Refused("bad_file");
        String text = new String(pref, StandardCharsets.UTF_8);
        String connect = entry(text, "connectString0");
        if (connect == null) throw new Refused("bad_file");
        String[] parts = connect.split(":");
        if (parts.length < 3 || !"ssl".equalsIgnoreCase(parts[2].trim())) throw new Refused("not_tls");
        String host = parts[0].trim();
        int port;
        try { port = Integer.parseInt(parts[1].trim()); } catch (NumberFormatException e) { throw new Refused("bad_file"); }
        if (host.isEmpty() || port < 1 || port > 65535 || !(isIp(host) || HOSTNAME.matcher(host).matches())) throw new Refused("bad_file");
        byte[] client = named(entries, entry(text, "certificateLocation0"));
        byte[] ca = named(entries, entry(text, "caLocation0"));
        if (client == null || ca == null) throw new Refused("bad_file");
        // the package carries its own passwords: nothing here is ever asked of the user
        try {
            takeCa(ca, entry(text, "caPassword0"));
            takeClient(client, entry(text, "clientPassword0"));
        } catch (Refused e) {
            throw new Refused("need_password".equals(e.code) ? "bad_password" : e.code);
        }
        String name = entry(text, "description0");
        JSObject o = new JSObject();
        o.put("ok", true);
        o.put("host", host);
        o.put("port", port);
        o.put("name", name == null ? "" : cut(name, MAX_NAME));
        o.put("state", stateObject());
        return o;
    }

    // Only the entries a connection package is read for, each under its own limit, and no more than 64 of them. The
    // names are never used as paths: nothing is written to disk.
    private Map<String, byte[]> unzip(byte[] data) throws Refused {
        Map<String, byte[]> out = new HashMap<>();
        int total = 0, count = 0;
        try (ZipInputStream zin = new ZipInputStream(new ByteArrayInputStream(data))) {
            for (ZipEntry e; (e = zin.getNextEntry()) != null; ) {
                if (++count > PKG_ENTRIES) break;
                String name = e.getName() == null ? "" : e.getName();
                if (e.isDirectory() || name.length() > 512) continue;
                String b = base(name).toLowerCase(Locale.US);
                if (!b.equals("config.pref") && !b.endsWith(".p12") && !b.endsWith(".pfx")) continue;
                ByteArrayOutputStream bytes = new ByteArrayOutputStream();
                byte[] buf = new byte[16384];
                for (int n; (n = zin.read(buf)) > 0; ) {
                    total += n;
                    if (bytes.size() + n > PKG_ENTRY || total > PKG_TOTAL) throw new Refused("too_large");
                    bytes.write(buf, 0, n);
                }
                out.put(name, bytes.toByteArray());
            }
        } catch (Refused e) {
            throw e;
        } catch (IOException | IllegalArgumentException e) {
            throw new Refused("bad_file");
        }
        return out;
    }

    // <entry key="connectString0" class="class java.lang.String">1.2.3.4:8089:ssl</entry>, stream 0 only.
    private static String entry(String pref, String key) {
        Matcher m = Pattern.compile("<entry[^>]*\\bkey=\"" + Pattern.quote(key) + "\"[^>]*>([^<]*)</entry>",
            Pattern.CASE_INSENSITIVE).matcher(pref);
        if (!m.find()) return null;
        String v = m.group(1).trim();
        return v.isEmpty() ? null : v;
    }

    private static byte[] named(Map<String, byte[]> entries, String location) {
        if (location == null) return null;
        String want = base(location);
        for (Map.Entry<String, byte[]> e : entries.entrySet()) if (base(e.getKey()).equalsIgnoreCase(want)) return e.getValue();
        return null;
    }

    private static String base(String name) {
        String s = name.replace('\\', '/');
        int cut = s.lastIndexOf('/');
        return cut < 0 ? s : s.substring(cut + 1);
    }

    /* ---------- the certificates ---------- */

    /* A client .p12: a key and the certificate that goes with it. A password of null means "try the ones it usually
     * is" (none, then TAK's own documented default) and ask for one only when neither opens the file. Only a .p12 is
     * read here: Android has no reader for a key in a PEM file. */
    private void takeClient(byte[] data, String password) throws Refused {
        if (text(data).contains("-----BEGIN")) throw new Refused("bad_file");
        String[] tries = password == null ? new String[] { "", DEFAULT_PASSWORD } : new String[] { password };
        KeyStore ks = null;
        String used = "";
        boolean wantsPassword = false;
        for (String p : tries) {
            try { ks = p12(data, p); used = p; break; }
            catch (Refused e) { if ("bad_password".equals(e.code)) wantsPassword = true; else throw e; }
        }
        if (ks == null) throw new Refused(!wantsPassword ? "bad_file" : password == null ? "need_password" : "bad_password");
        X509Certificate cert = null;
        try {
            for (Enumeration<String> a = ks.aliases(); a.hasMoreElements(); ) {
                String alias = a.nextElement();
                if (!ks.isKeyEntry(alias)) continue;
                java.security.cert.Certificate[] chain = ks.getCertificateChain(alias);
                if (chain != null && chain.length > 0 && chain[0] instanceof X509Certificate) { cert = (X509Certificate) chain[0]; break; }
            }
        } catch (GeneralSecurityException e) {
            throw new Refused("bad_file");
        }
        if (cert == null) throw new Refused("bad_file");                                  // a truststore, or no key in it
        if (cert.getNotAfter().getTime() <= System.currentTimeMillis()) throw new Refused("expired");
        clientP12 = data;
        clientPassword = used;
        clientSummary = summary(cert);
        saveClient();
    }

    // A CA file: a truststore .p12, or certificates as PEM or DER. Only the certificate authorities in it are kept;
    // they, and nothing else, become the trust anchors of every connection.
    private void takeCa(byte[] data, String password) throws Refused {
        List<X509Certificate> found = new ArrayList<>();
        if (text(data).contains("-----BEGIN CERTIFICATE-----")) {
            found = certificates(data);
        } else {
            String[] tries = password == null ? new String[] { "", DEFAULT_PASSWORD } : new String[] { password };
            KeyStore ks = null;
            boolean wantsPassword = false;
            for (String p : tries) {
                try { ks = p12(data, p); break; }
                catch (Refused e) { if ("bad_password".equals(e.code)) wantsPassword = true; else break; }
            }
            if (ks != null) {
                try {
                    for (Enumeration<String> a = ks.aliases(); a.hasMoreElements(); ) {
                        String alias = a.nextElement();
                        java.security.cert.Certificate c = ks.getCertificate(alias);
                        if (c instanceof X509Certificate) found.add((X509Certificate) c);
                        java.security.cert.Certificate[] chain = ks.getCertificateChain(alias);
                        if (chain != null) for (java.security.cert.Certificate x : chain) if (x instanceof X509Certificate) found.add((X509Certificate) x);
                    }
                } catch (GeneralSecurityException e) {
                    throw new Refused("bad_file");
                }
            } else {
                found = certificates(data);                                               // a certificate as DER
                if (found.isEmpty()) {
                    throw new Refused(!wantsPassword ? "bad_file" : password == null ? "need_password" : "bad_password");
                }
            }
        }
        List<X509Certificate> cas = new ArrayList<>();
        for (X509Certificate c : found) if (c.getBasicConstraints() >= 0 && !has(cas, c)) cas.add(c);
        if (cas.isEmpty()) throw new Refused("bad_file");
        caCerts = cas;
        saveCa();
    }

    private static boolean has(List<X509Certificate> list, X509Certificate c) {
        for (X509Certificate x : list) if (x.equals(c)) return true;
        return false;
    }

    private static KeyStore p12(byte[] data, String password) throws Refused {
        try {
            KeyStore ks = KeyStore.getInstance("PKCS12");
            ks.load(new ByteArrayInputStream(data), password.toCharArray());
            return ks;
        } catch (IOException e) {
            throw new Refused("bad_password");   // a .p12 whose MAC does not verify, or no .p12 at all
        } catch (GeneralSecurityException e) {
            throw new Refused("bad_file");
        }
    }

    private static List<X509Certificate> certificates(byte[] data) {
        List<X509Certificate> out = new ArrayList<>();
        try {
            CertificateFactory f = CertificateFactory.getInstance("X.509");
            for (java.security.cert.Certificate c : f.generateCertificates(new ByteArrayInputStream(data))) {
                if (c instanceof X509Certificate) out.add((X509Certificate) c);
            }
        } catch (CertificateException e) {
            return new ArrayList<>();
        }
        return out;
    }

    private static String text(byte[] data) {
        return new String(data, 0, Math.min(data.length, 4096), StandardCharsets.ISO_8859_1);
    }

    /* ---------- what is kept, and where ---------- */

    private SharedPreferences prefs() { return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    private synchronized void ensureLoaded() {
        if (loaded) return;
        loaded = true;
        SharedPreferences p = prefs();
        String client = p.getString("client", null);
        if (client != null) {
            String json = decrypt(client);
            if (json != null) {
                try {
                    JSONObject o = new JSONObject(json);
                    clientP12 = Base64.decode(o.optString("p12"), Base64.NO_WRAP);
                    clientPassword = o.optString("password", "");
                    clientSummary = new JSObject(p.getString("clientSummary", "{}"));
                    clientOnDisk = true;
                } catch (Exception e) {
                    clientP12 = null; clientSummary = null; clientOnDisk = false;
                }
            }
        }
        String ca = p.getString("ca", null);
        if (ca != null) caCerts = certificates(ca.getBytes(StandardCharsets.ISO_8859_1));
        try {
            JSONObject o = new JSONObject(p.getString("pins", "{}"));
            synchronized (pins) {
                for (Iterable<String> it = () -> o.keys(); ; ) { for (String k : it) pins.put(k, o.optString(k)); break; }
            }
        } catch (JSONException e) { /* none kept */ }
    }

    // The client's .p12 and the password it opens with, under a key that never leaves Android's keystore. Where that
    // is not to be had they stay in this process only, and the page is told so (kept: false).
    private void saveClient() {
        try {
            JSONObject rec = new JSONObject();
            rec.put("p12", Base64.encodeToString(clientP12, Base64.NO_WRAP));
            rec.put("password", clientPassword);
            prefs().edit().putString("client", encrypt(rec.toString()))
                .putString("clientSummary", clientSummary.toString()).apply();
            clientOnDisk = true;
        } catch (Exception e) {
            prefs().edit().remove("client").remove("clientSummary").apply();
            clientOnDisk = false;
        }
    }

    private void saveCa() {
        StringBuilder pem = new StringBuilder();
        for (X509Certificate c : caCerts) {
            try {
                pem.append("-----BEGIN CERTIFICATE-----\n")
                   .append(Base64.encodeToString(c.getEncoded(), Base64.NO_WRAP | Base64.CRLF))
                   .append("\n-----END CERTIFICATE-----\n");
            } catch (GeneralSecurityException e) { /* left out */ }
        }
        prefs().edit().putString("ca", pem.toString()).apply();
    }

    private void savePins() {
        JSONObject o = new JSONObject();
        for (Map.Entry<String, String> e : pins.entrySet()) {
            try { o.put(e.getKey(), e.getValue()); } catch (JSONException x) { /* not reached */ }
        }
        prefs().edit().putString("pins", o.toString()).apply();
    }

    private static SecretKey key() throws GeneralSecurityException, IOException {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build());
        return g.generateKey();
    }

    private static String encrypt(String s) throws GeneralSecurityException, IOException {
        Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
        c.init(Cipher.ENCRYPT_MODE, key());
        byte[] iv = c.getIV(), ct = c.doFinal(s.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[1 + iv.length + ct.length];
        out[0] = (byte) iv.length;
        System.arraycopy(iv, 0, out, 1, iv.length);
        System.arraycopy(ct, 0, out, 1 + iv.length, ct.length);
        return Base64.encodeToString(out, Base64.NO_WRAP);
    }

    // null when it cannot be read (a backup restored on another device, a key gone): the certificate is picked again.
    private static String decrypt(String b) {
        try {
            byte[] all = Base64.decode(b, Base64.NO_WRAP);
            int n = all[0];
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 1, n));
            return new String(c.doFinal(all, 1 + n, all.length - 1 - n), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean canEncrypt() {
        try { return key() != null; } catch (Exception e) { return false; }
    }

    private JSObject stateObject() {
        JSObject o = new JSObject();
        o.put("client", clientSummary == null ? JSONObject.NULL : clientSummary);   // null, not a missing key
        JSArray ca = new JSArray();
        for (X509Certificate c : caCerts) ca.put(summary(c));
        o.put("ca", ca);
        o.put("kept", clientOnDisk);
        o.put("canEncrypt", canEncrypt());
        return o;
    }

    /* ---------- the link ---------- */

    private SSLContext context() throws GeneralSecurityException, IOException, Refused {
        KeyStore client = p12(clientP12, clientPassword);
        KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        kmf.init(client, clientPassword.toCharArray());
        KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType());
        trust.load(null);
        int i = 0;
        for (X509Certificate c : caCerts) trust.setCertificateEntry("ca" + (i++), c);
        TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        tmf.init(trust);                                          // the user's own CA and nothing else
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(kmf.getKeyManagers(), tmf.getTrustManagers(), random);
        return ctx;
    }

    /* The connection, on its own thread: open, hand shake, check the name or the fingerprint, then read until it
     * ends. A link closed meanwhile (a new connect, disconnect, the app in the background) is left to the closer:
     * nothing more is reported for it. */
    private void run(Link l, SSLContext ctx) {
        SSLSocket s = null;
        try {
            s = (SSLSocket) ctx.getSocketFactory().createSocket();
            l.sock = s;
            if (l.closed.get()) { quietly(s); return; }
            long deadline = System.currentTimeMillis() + CONNECT_TIMEOUT;   // 15 s for the connection and the handshake
            s.connect(new InetSocketAddress(l.host, l.port), CONNECT_TIMEOUT);
            s.setSoTimeout((int) Math.max(1000, deadline - System.currentTimeMillis()));
            s.setKeepAlive(true);
            s.setTcpNoDelay(true);
            s.setEnabledProtocols(modern(s.getSupportedProtocols()));
            if (!isIp(l.host)) {
                try {
                    SSLParameters p = s.getSSLParameters();
                    List<SNIServerName> names = new ArrayList<>();
                    names.add(new SNIHostName(l.host));
                    p.setServerNames(names);
                    s.setSSLParameters(p);
                } catch (Exception e) { /* no SNI for this name: the handshake goes on without it */ }
            }
            s.startHandshake();
            java.security.cert.Certificate[] chain = s.getSession().getPeerCertificates();
            if (chain.length == 0 || !(chain[0] instanceof X509Certificate)) { close(l, "FAILED", null); return; }
            X509Certificate peer = (X509Certificate) chain[0];
            String fp = fingerprint(peer);
            String at = l.host + ":" + l.port;
            String pin;
            synchronized (pins) { pin = pins.get(at); }
            // The socket checks no name by itself. Android's own verifier wants a matching subjectAltName (on older
            // releases it falls back to the common name when the certificate carries no DNS name at all, and for an
            // address it always wants an IP entry), so a TAK server certificate with one name in it usually does not
            // verify: the user confirms its fingerprint once and it is pinned. The chain is checked either way.
            boolean nameOk = false;
            try { nameOk = HttpsURLConnection.getDefaultHostnameVerifier().verify(l.host, s.getSession()); }
            catch (Exception e) { nameOk = false; }
            if (pin != null && !pin.equals(fp)) { remember(at, peer); close(l, "PIN_CHANGED", peer(peer)); return; }
            if (pin == null && !nameOk) { remember(at, peer); close(l, "NAME_MISMATCH", peer(peer)); return; }
            if (l.closed.get()) return;
            s.setSoTimeout(0);
            l.out = s.getOutputStream();
            JSObject st = new JSObject();
            st.put("state", "open");
            st.put("peer", peer(peer));
            st.put("pinned", pin != null);
            status(l.token, st);
            reader(l, s.getInputStream());
            close(l, "CLOSED", null);
        } catch (Throwable t) {
            close(l, code(t), null);
            quietly(s);
        }
    }

    // TLS 1.2 and up only.
    private static String[] modern(String[] supported) {
        List<String> out = new ArrayList<>();
        for (String p : supported) if ("TLSv1.2".equals(p) || "TLSv1.3".equals(p)) out.add(p);
        if (out.isEmpty()) Collections.addAll(out, "TLSv1.2");
        return out.toArray(new String[0]);
    }

    /* Whole events out of the bytes: framed at </event>, counting the <event> openings, so an event nested in another
     * does not end the outer one. Anything between events (the declaration, whitespace) is thrown away, and an event
     * over the limit is dropped and counted. */
    private void reader(Link l, InputStream in) throws IOException {
        byte[] buf = new byte[16384];
        byte[] held = new byte[8192];
        int len = 0, depth = 0, scan = 0;
        for (int n; (n = in.read(buf)) > 0; ) {
            if (l.closed.get()) return;
            if (len + n > MAX_EVENT) {                                   // this event is past the limit: dropped and
                dropped(l, 1);                                           // counted, and what came with it is searched
                len = 0; depth = 0; scan = 0;                            // for the next one
            }
            if (len + n > held.length) {
                byte[] bigger = new byte[Math.min(Math.max(held.length * 2, len + n), MAX_EVENT + 8)];
                System.arraycopy(held, 0, bigger, 0, len);
                held = bigger;
            }
            System.arraycopy(buf, 0, held, len, n);
            len += n;
            int i = scan;
            while (i < len) {
                if (depth == 0) {
                    if (i + 7 > len) break;                              // too few bytes to tell: they wait for more
                    if (!open(held, i, len)) { i++; continue; }
                    if (i > 0) { System.arraycopy(held, i, held, 0, len - i); len -= i; i = 0; }   // the event starts at 0
                    depth = 1; i += 6;
                    continue;
                }
                if (i + 8 > len) break;
                if (open(held, i, len)) { depth++; i += 6; continue; }
                if (shut(held, i, len)) {
                    i += 8;
                    if (--depth == 0) {
                        queue(l, new String(held, 0, i, StandardCharsets.UTF_8), i);
                        System.arraycopy(held, i, held, 0, len - i);
                        len -= i; i = 0;
                    }
                    continue;
                }
                i++;
            }
            if (depth == 0 && len > 7) {                                 // between events: only a part tag is kept
                int gone = len - 7;
                System.arraycopy(held, gone, held, 0, 7);
                len = 7; i -= gone;
            }
            scan = Math.max(0, i);
        }
    }

    private static boolean open(byte[] b, int i, int len) {
        if (i + 7 > len) return false;
        if (b[i] != '<' || b[i + 1] != 'e' || b[i + 2] != 'v' || b[i + 3] != 'e' || b[i + 4] != 'n' || b[i + 5] != 't') return false;
        byte c = b[i + 6];
        return c == '>' || c == '/' || c == ' ' || c == '\t' || c == '\n' || c == '\r';
    }

    private static boolean shut(byte[] b, int i, int len) {
        if (i + 8 > len) return false;
        return b[i] == '<' && b[i + 1] == '/' && b[i + 2] == 'e' && b[i + 3] == 'v' && b[i + 4] == 'e'
            && b[i + 5] == 'n' && b[i + 6] == 't' && b[i + 7] == '>';
    }

    // An event waiting for the next batch. Over the cap the oldest go, counted for the page as "dropped".
    private void queue(Link l, String text, int bytes) {
        synchronized (l.pending) {
            l.pending.add(text);
            l.sizes.add(bytes);
            l.pendingBytes += bytes;
            while (l.pending.size() > MAX_PENDING_EVENTS || l.pendingBytes > MAX_PENDING_BYTES) {
                Integer old = l.sizes.poll();
                if (old == null || l.pending.poll() == null) break;
                l.pendingBytes -= old;
                l.dropped++;
            }
            if (!l.flushing) { l.flushing = true; main.postDelayed(() -> flush(l), BATCH_MS); }
        }
    }

    private void dropped(Link l, int n) {
        synchronized (l.pending) {
            l.dropped += n;
            if (!l.flushing) { l.flushing = true; main.postDelayed(() -> flush(l), BATCH_MS); }
        }
    }

    private void flush(Link l) {
        JSArray events = new JSArray();
        int dropped;
        synchronized (l.pending) {
            l.flushing = false;
            for (String s; (s = l.pending.poll()) != null; ) events.put(s);
            dropped = l.dropped;
            l.pendingBytes = 0; l.dropped = 0;
        }
        if (events.length() == 0 && dropped == 0) return;
        JSObject o = new JSObject();
        o.put("token", l.token);
        o.put("events", events);
        o.put("dropped", dropped);
        notifyListeners("events", o);
    }

    private void status(long token, JSObject st) {
        JSObject o = new JSObject();
        o.put("token", token);
        o.put("status", st);
        notifyListeners("status", o);
    }

    /* Closing: once only, from any thread. code null closes the link the page replaced, which reports nothing. */
    private void close(Link l, String code, JSObject peer) {
        if (l == null || !l.closed.compareAndSet(false, true)) return;
        if (link == l) link = null;
        final SSLSocket s = l.sock;
        quietly(s);
        l.writer.shutdownNow();
        main.post(() -> {
            if (l.pinger != null) { main.removeCallbacks(l.pinger); l.pinger = null; }
            flush(l);
            if (code == null) return;
            JSObject st = new JSObject();
            st.put("state", "closed");
            st.put("code", code);
            if (peer != null) st.put("peer", peer);
            status(l.token, st);
        });
    }

    private static void quietly(SSLSocket s) {
        if (s == null) return;
        try { s.close(); } catch (IOException e) { /* closed already */ }
    }

    // Why a connection ended, by the kind of failure alone: no message of it ever reaches the page or a log.
    private static String code(Throwable t) {
        Throwable c = t;
        for (int hop = 0; c != null && hop < 8; c = c.getCause(), hop++) {     // (a cause that leads back to itself)
            if (c instanceof CertificateExpiredException) return "SERVER_CERT_EXPIRED";
            if (c instanceof java.security.cert.CertPathValidatorException || c instanceof CertificateException) return "UNTRUSTED";
            if (c == c.getCause()) break;
        }
        if (t instanceof SSLException) {
            String m = t.getMessage() == null ? "" : t.getMessage().toLowerCase(Locale.US);
            for (String alert : CLIENT_ALERTS) if (m.contains(alert)) return "CLIENT_REJECTED";
            return "NOT_TLS";                                    // TLS was spoken to something that does not speak it
        }
        if (t instanceof UnknownHostException) return "NOT_FOUND";
        if (t instanceof ConnectException) return "REFUSED";
        if (t instanceof SocketTimeoutException) return "TIMEOUT";
        if (t instanceof NoRouteToHostException || t instanceof PortUnreachableException) return "UNREACHABLE";
        if (t instanceof SocketException) return "RESET";
        return "FAILED";
    }

    private void remember(String at, X509Certificate cert) {
        synchronized (refused) { refused.put(at, peer(cert)); }
    }

    /* ---------- the fingerprint dialog ---------- */

    /* The same words as the desktop dialog, in the same two cases: a certificate for another name, and one that is
     * not the certificate the user trusted before — the second says so plainly and shows both fingerprints, since it
     * is the more serious of the two. Cancel is the safe answer in either. */
    private void askPin(PluginCall call, String at, JSObject peer, String pinned) {
        if (getActivity() == null || getActivity().isFinishing()) { canceled(call); return; }
        if (pinDialog != null) { pinDialog.dismiss(); pinDialog = null; }
        if (pinCall != null) { canceled(pinCall); pinCall = null; }
        pinCall = call;
        final String seen = peer.optString("fingerprint");
        final boolean changed = pinned != null && !pinned.equals(seen);
        AlertDialog dialog = new AlertDialog.Builder(getActivity())
            .setTitle(changed ? "This server's certificate is not the one you trusted before."
                : "This server's certificate is for another name.")
            .setMessage("Server: " + at
                + "\nCertificate: " + peer.optString("subject")
                + "\nSHA-256: " + seen
                + (changed ? "\nBefore: " + pinned : "")
                + (changed ? "\n\nTrust it only if your TAK administrator tells you it was replaced."
                    : "\n\nTrust it only if this matches what your TAK administrator gives you."))
            .setPositiveButton("Trust this server", (d, which) -> {
                pinDialog = null; pinCall = null;
                io.execute(() -> {
                    ensureLoaded();
                    synchronized (pins) { pins.put(at, seen); }
                    savePins();
                    JSObject o = new JSObject();
                    o.put("ok", true);
                    call.resolve(o);
                });
            })
            .setNegativeButton("Cancel", (d, which) -> { pinDialog = null; pinCall = null; canceled(call); })
            .setOnCancelListener(d -> { pinDialog = null; pinCall = null; canceled(call); })   // back, or a tap outside
            .create();
        pinDialog = dialog;
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_NEGATIVE).requestFocus();                          // Cancel is the default
    }

    /* ---------- sending: the page passes values, this writes the XML ---------- */

    // 20 events a second, 40 in a burst.
    private static boolean allow(Link l) {
        synchronized (l) {
            long now = System.currentTimeMillis();
            l.tokens = Math.min(BURST, l.tokens + (now - l.tokensAt) * RATE / 1000.0);
            l.tokensAt = now;
            if (l.tokens < 1) return false;
            l.tokens -= 1;
            return true;
        }
    }

    private void write(Link l, byte[] bytes) {
        l.queued.addAndGet(bytes.length);
        try {
            l.writer.execute(() -> {
                try {
                    OutputStream out = l.out;
                    if (!l.closed.get() && out != null) { out.write(bytes); out.flush(); }
                } catch (IOException e) {
                    close(l, "RESET", null);
                } finally {
                    l.queued.addAndGet(-bytes.length);
                }
            });
        } catch (RuntimeException e) {                       // the link was closed between the check and here
            l.queued.addAndGet(-bytes.length);
        }
    }

    private void pinging(Link l, boolean on) {
        if (l.closed.get()) return;
        if (l.pinger != null) { main.removeCallbacks(l.pinger); l.pinger = null; }
        l.ping = on;
        if (!on) return;
        l.pinger = new Runnable() {
            public void run() {
                if (l.closed.get() || !l.ping) return;
                if (l.out != null && l.queued.get() < MAX_BACKLOG) write(l, ping(l).getBytes(StandardCharsets.UTF_8));
                main.postDelayed(this, PING_MS);
            }
        };
        main.postDelayed(l.pinger, PING_MS);
    }

    // The keepalive: a position-less control event, so that a server which drops quiet clients keeps this one.
    private static String ping(Link l) {
        long now = System.currentTimeMillis();
        return head(l.pingUid, "t-x-c-t", DEFAULT_HOW, now, now + 60000)
            + "<point lat=\"0.0\" lon=\"0.0\" hae=\"9999999.0\" ce=\"9999999.0\" le=\"9999999.0\"/><detail/></event>";
    }

    private static String head(String uid, String type, String how, long now, long stale) {
        return "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
            + "<event version=\"2.0\" uid=\"" + xml(uid) + "\" type=\"" + xml(type) + "\" how=\"" + xml(how)
            + "\" time=\"" + stamp(now) + "\" start=\"" + stamp(now) + "\" stale=\"" + stamp(stale) + "\">";
    }

    /* One event out of what the page passed: every value checked here, the times taken from this device's clock, and
     * every string escaped. The page cannot write XML of its own, nor smuggle a second event into a value. */
    private String event(JSObject w, long now) throws Refused {
        if (w == null) throw new Refused("bad_event");
        String uid = w.optString("uid", ""), type = w.optString("type", ""), how = w.optString("how", "");
        if (!UID_OK.matcher(uid).matches() || uid.length() > MAX_UID) throw new Refused("bad_event");
        boolean known = "u-rb-a".equals(type) || "t-x-d-d".equals(type);
        if (!known) for (Pattern p : TYPES) if (p.matcher(type).matches()) { known = true; break; }
        if (!known) throw new Refused("bad_event");
        if (how.isEmpty()) how = DEFAULT_HOW;
        if (!HOW_OK.matcher(how).matches()) throw new Refused("bad_event");
        double stale = w.optDouble("staleS", Double.NaN);
        if (!(stale >= 5 && stale <= 2592000) || stale != Math.floor(stale)) throw new Refused("bad_event");
        double lat = w.optDouble("lat", Double.NaN), lon = w.optDouble("lon", Double.NaN);
        if (!(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180)) throw new Refused("bad_event");
        StringBuilder b = new StringBuilder(512);
        b.append(head(uid, type, how, now, now + (long) stale * 1000));
        b.append("<point lat=\"").append(num(lat, 7)).append("\" lon=\"").append(num(lon, 7))
         .append("\" hae=\"").append(unknown(w, "hae")).append("\" ce=\"").append(unknown(w, "ce"))
         .append("\" le=\"").append(unknown(w, "le")).append("\"/>");
        b.append("<detail>");
        JSONArray detail = w.optJSONArray("detail");
        if (detail != null) {
            int[] nodes = { 0 };
            for (int i = 0; i < detail.length(); i++) node(b, detail.optJSONObject(i), 1, nodes);
        }
        b.append("</detail></event>");
        return b.toString();
    }

    // A node of <detail>: its name, its own attributes, its text and its children, within the depth and the count.
    private void node(StringBuilder b, JSONObject n, int depth, int[] nodes) throws Refused {
        if (n == null) throw new Refused("bad_event");
        if (depth > MAX_DETAIL_DEPTH || ++nodes[0] > MAX_DETAIL_NODES) throw new Refused("bad_event");
        String name = n.optString("name", "");
        if (!NODE_NAME.matcher(name).matches()) throw new Refused("bad_event");
        b.append('<').append(name);
        JSONObject attrs = n.optJSONObject("attrs");
        if (attrs != null) {
            for (Iterable<String> it = () -> attrs.keys(); ; ) {
                for (String k : it) {
                    if (!NODE_NAME.matcher(k).matches()) throw new Refused("bad_event");
                    String v = attrs.isNull(k) ? "" : String.valueOf(attrs.opt(k));
                    if (v.length() > MAX_VALUE) throw new Refused("bad_event");
                    b.append(' ').append(k).append("=\"").append(xml(v)).append('"');
                }
                break;
            }
        }
        JSONArray kids = n.optJSONArray("kids");
        String text = n.isNull("text") ? "" : n.optString("text", "");
        if (text.length() > MAX_VALUE) throw new Refused("bad_event");
        if ((kids == null || kids.length() == 0) && text.isEmpty()) { b.append("/>"); return; }
        b.append('>').append(xml(text));
        if (kids != null) for (int i = 0; i < kids.length(); i++) node(b, kids.optJSONObject(i), depth + 1, nodes);
        b.append("</").append(name).append('>');
    }

    // A height or an accuracy the page does not know: CoT's own 9999999.0.
    private static String unknown(JSObject w, String key) {
        double v = w.optDouble(key, Double.NaN);
        if (w.isNull(key) || Double.isNaN(v) || Double.isInfinite(v)) return "9999999.0";
        return num(v, 1);
    }

    /* ---------- the app's own life ---------- */

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        // The app is no longer in front (the file picker and the share sheet do this too): the link goes, and nothing
        // here reopens it. A call waiting for the picker is untouched, so it still answers when the user comes back.
        close(link, "BACKGROUND", null);
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        close(link, null, null);
        if (pinDialog != null) { pinDialog.dismiss(); pinDialog = null; }
        if (pinCall != null) { canceled(pinCall); pinCall = null; }
        held = null;
        io.shutdownNow();
    }

    /* ---------- small things ---------- */

    private static boolean okToken(Double t) {
        return t != null && !t.isNaN() && !t.isInfinite() && t == Math.floor(t) && t >= 1 && t <= MAX_SAFE;
    }

    // An address rather than a name: no SNI is sent for it, and Android's verifier wants an IP entry in the
    // certificate for it (a bare IPv6 address carries colons; the page never brackets it).
    private static boolean isIp(String host) {
        return IPV4.matcher(host).matches() || host.indexOf(':') >= 0;
    }

    private JSObject summary(X509Certificate c) {
        JSObject o = new JSObject();
        o.put("subject", name(c.getSubjectX500Principal().getName()));
        o.put("issuer", name(c.getIssuerX500Principal().getName()));
        o.put("validTo", c.getNotAfter().getTime());
        o.put("fingerprint", fingerprint(c));
        return o;
    }

    private JSObject peer(X509Certificate c) {
        JSObject o = new JSObject();
        o.put("subject", name(c.getSubjectX500Principal().getName()));
        o.put("validTo", c.getNotAfter().getTime());
        o.put("fingerprint", fingerprint(c));
        return o;
    }

    // The common name of a certificate's subject, or the whole name where it has none.
    private static String name(String dn) {
        Matcher m = Pattern.compile("(?:^|,)\\s*CN=([^,]*)").matcher(dn);
        String s = m.find() ? m.group(1).trim() : dn;
        return cut(s.replace('\n', ' ').replace('\r', ' '), MAX_UID);
    }

    private static String fingerprint(X509Certificate c) {
        try {
            byte[] d = MessageDigest.getInstance("SHA-256").digest(c.getEncoded());
            StringBuilder b = new StringBuilder(d.length * 3);
            for (byte x : d) {
                if (b.length() > 0) b.append(':');
                b.append(String.format(Locale.US, "%02X", x & 0xff));
            }
            return b.toString();
        } catch (GeneralSecurityException e) {
            return "";
        }
    }

    private static String stamp(long ms) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(ms));
    }

    private static String num(double v, int digits) {
        String s = String.format(Locale.US, "%." + digits + "f", v);
        if (s.indexOf('.') >= 0) {
            s = s.replaceAll("0+$", "");
            if (s.endsWith(".")) s += "0";
        }
        return s;
    }

    private static String cut(String s, int max) { return s.length() <= max ? s : s.substring(0, max); }

    // XML 1.0 text: the five entities escaped, and the characters it forbids dropped (a surrogate pair kept whole).
    private static String xml(String s) {
        StringBuilder b = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '&') b.append("&amp;");
            else if (c == '<') b.append("&lt;");
            else if (c == '>') b.append("&gt;");
            else if (c == '"') b.append("&quot;");
            else if (c == '\'') b.append("&apos;");
            else if (c == '\t' || c == '\n' || c == '\r' || (c >= 0x20 && c <= 0xD7FF) || (c >= 0xE000 && c <= 0xFFFD)) b.append(c);
            else if (Character.isHighSurrogate(c) && i + 1 < s.length() && Character.isLowSurrogate(s.charAt(i + 1))) {
                b.append(c).append(s.charAt(++i));
            }
        }
        return b.toString();
    }

    private String hex(int bytes) {
        byte[] b = new byte[bytes];
        random.nextBytes(b);
        StringBuilder s = new StringBuilder(bytes * 2);
        for (byte x : b) s.append(String.format(Locale.US, "%02x", x & 0xff));
        return s.toString();
    }

    private static void ok(PluginCall call) {
        JSObject o = new JSObject();
        o.put("ok", true);
        call.resolve(o);
    }

    private static void ok(PluginCall call, JSObject state) {
        JSObject o = new JSObject();
        o.put("ok", true);
        o.put("state", state);
        call.resolve(o);
    }

    private static void canceled(PluginCall call) {
        JSObject o = new JSObject();
        o.put("canceled", true);
        call.resolve(o);
    }

    // Never a rejection and never a message: the page gets one of the codes it knows.
    private static void fail(PluginCall call, String code) {
        JSObject o = new JSObject();
        o.put("error", code);
        call.resolve(o);
    }
}

package com.luiscintron.gengis;

/* GenGIS Android app - the live link to a TAK server (js/tak.js, through js/native.js). The Android counterpart of the
 * desktop app's electron/tak.js, with the same calls, the same replies, the same close codes and the same limits:
 * - the certificates are picked, read and kept here. The page only ever receives a summary of them (subject, issuer,
 *   expiry, SHA-256 fingerprint): never a path, a file name, file bytes, a password or a raw error message. The client
 *   .p12 and the password it was opened with are kept under an AES-GCM key in Android's keystore (its own alias, as
 *   CloudPlugin does); where that fails they are kept in memory only, until the app closes. The CA certificates and
 *   the fingerprints the user confirmed are public, and are kept in clear. All of it lives in one file under
 *   getNoBackupFilesDir(), written whole or not at all, so that nothing of the server goes into a cloud backup.
 * - TLS 1.2 and up, client certificate, and a trust manager holding the user's CA alone. Validation is never switched
 *   off. As TLS works, the client certificate is shown to whatever answers on that address during the handshake,
 *   before this side has judged the server's own certificate: a server that fails the checks below has already seen
 *   it. It carries no secret (the key stays here), and the user named the address. A server certificate whose
 *   name does not match (the normal case: TAK Server's own script puts one name in it) stops the connection with
 *   NAME_MISMATCH until the user has confirmed its fingerprint in the dialog below; the chain must still lead to
 *   the user's CA, and a confirmed fingerprint that later changes stops it again.
 * - receive: whole XML events, framed on the bytes, handed to the page in batches. Nothing is answered: the server's
 *   protocol offer goes to the page like any other event and is ignored there.
 * - send: one event at a time, written here from the values the page passes, rate-limited. The page cannot write
 *   XML of its own.
 * - the link is closed when the app leaves the foreground (BACKGROUND) and never reopened from here: the page
 *   reconnects when it is visible again.
 * Added to the generated project by scripts/android-prepare.js. */

import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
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
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.NoRouteToHostException;
import java.net.PortUnreachableException;
import java.net.Socket;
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
import java.util.Iterator;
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
    private static final double LINK_RATE = 1, LINK_BURST = 10;   // connections: 10 in 10 s, and no more
    private static final int MAX_BACKLOG = 1 << 20;        // bytes waiting to be written: over it, "busy"
    private static final int MAX_DETAIL_NODES = 3000, MAX_DETAIL_DEPTH = 8, MAX_VALUE = 4096;
    private static final int PKG_ENTRIES = 64;             // a connection package
    private static final int PKG_ENTRY = 1 << 20, PKG_TOTAL = 4 << 20;
    private static final int MAX_CERT = 1 << 20;           // a certificate file
    private static final long HELD_MS = 5 * 60 * 1000;     // how long bytes wait for their password
    private static final int MAX_TRIES = 5;                // and how many passwords they are tried with ("gone")
    private static final int PING_MS = 30000;              // the keepalive ping, while it is switched on
    private static final int MAX_UID = 128, MAX_PASSWORD = 256, MAX_NAME = 64;
    private static final int MAX_PREF = 65536;             // config.pref: larger than any package writes
    private static final double UNKNOWN = 9999999;         // CoT's own "not known", and the largest value taken
    private static final long MAX_SAFE = 9007199254740991L; // the page counts its tokens up in a JavaScript number

    // Kept in a file of its own under getNoBackupFilesDir(): the generated project has android:allowBackup on, and
    // neither the certificate nor the server's address belongs in a cloud backup.
    private static final String STORE = "tak.json";
    private static final int MAX_STORE = 16 << 20;          // room for everything the caps above allow to be kept
    private static final String KEY_ALIAS = "gengis-tak";
    private static final String DEFAULT_PASSWORD = "atakatak";  // TAK's own documented default, tried before asking
    private static final String DEFAULT_HOW = "h-g-i-g-o";

    private static final Pattern HOSTNAME = Pattern.compile(
        "^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$", Pattern.CASE_INSENSITIVE);
    private static final Pattern IPV4 = Pattern.compile(
        "^(?:(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)\\.){3}(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)$");
    private static final Pattern IPV6 = Pattern.compile("^[0-9A-Fa-f:.]{2,45}(%[0-9A-Za-z_.-]{1,32})?$");
    private static final Pattern UID_OK = Pattern.compile("^[^\\p{Cntrl}]{1,128}$");
    private static final Pattern HOW_OK = Pattern.compile("^[a-z](-[a-z0-9]{1,4}){1,5}$");
    private static final Pattern NODE_NAME = Pattern.compile("^[A-Za-z_][A-Za-z0-9_.-]{0,63}$");
    private static final Pattern[] TYPES = {
        Pattern.compile("^a-[a-z.]-[A-Za-z0-9-]{1,60}$"),
        Pattern.compile("^b-m-[pr](-[A-Za-z0-9]+){0,5}$"),
        Pattern.compile("^u-d-[a-z]+(-[a-z]+){0,2}$")
    };
    /* What a failure says about itself, read from the messages of the whole chain with _ and : taken for spaces, so
     * that OpenSSL's words and BoringSSL's own (WRONG_VERSION_NUMBER, SSLV3_ALERT_BAD_CERTIFICATE, "Received fatal
     * alert: bad_certificate") are one list. Used to choose a code and nothing else: no message is ever logged or
     * passed on, and the kind of the failure is looked at first, since Android words an expired certificate
     * "Certificate expired at ..." — which is not the server saying anything about ours. */
    private static final String[] NOT_TLS_SIGNS = { "unable to parse tls packet header", "wrong version number",
        "unknown protocol", "record layer failure", "packet length too long", "protocol version", "not an ssl",
        "http request", "https proxy request" };
    // the TLS alerts a server sends about the client's own certificate: the word alert is part of each
    private static final String[] CLIENT_ALERTS = { "alert bad certificate", "alert unsupported certificate",
        "alert certificate revoked", "alert certificate expired", "alert certificate unknown", "alert unknown ca",
        "alert certificate required", "alert access denied", "alert no certificate" };

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();   // picking, reading and keeping files
    private final SecureRandom random = new SecureRandom();

    // what is stored, read once and then held here (the client's bytes and password only in this process)
    private boolean loaded;
    private JSONObject store = new JSONObject();
    private byte[] clientP12;
    private String clientPassword = "";
    private JSObject clientSummary;
    private boolean clientOnDisk;
    private List<X509Certificate> caCerts = new ArrayList<>();
    private final Map<String, String> pins = new HashMap<>();                 // "host:port" -> SHA-256 fingerprint

    private volatile Link link;                                               // the one link of this app
    private volatile boolean paused;                                          // the app is not in front: no link stays
    private double links = LINK_BURST;                                        // connections left, guarded by this
    private long linksAt = SystemClock.elapsedRealtime();
    private volatile Held held;                                               // bytes waiting for their password
    private final Map<String, JSObject> refused = new HashMap<>();            // "host:port" -> the peer last refused
    private volatile AlertDialog pinDialog;                                   // open dialog, closed with the plugin
    private volatile PluginCall pinCall, pickCall;                            // the dialog's, and the picker's

    /* A certificate file whose password the user still has to give: kept in memory for five minutes, bytes only. */
    private static final class Held {
        final String kind; final byte[] bytes; final long at;
        int tries;                                                            // passwords tried on it
        Held(String kind, byte[] bytes, long at) { this.kind = kind; this.bytes = bytes; this.at = at; }
    }

    /* One connection. Everything about it lives here, so that a link replaced part way through its handshake, or
     * closed while an event is being written, touches nothing of the next one. */
    private static final class Link {
        final long token; final String host; final int port; final String pingUid;
        volatile Socket plain;                                                // what the TLS socket is layered over
        volatile SSLSocket sock;
        volatile OutputStream out;
        final AtomicBoolean closed = new AtomicBoolean(false);
        final AtomicInteger queued = new AtomicInteger();                     // bytes waiting to be written
        final ExecutorService writer = Executors.newSingleThreadExecutor();
        final ArrayDeque<String> pending = new ArrayDeque<>();                // events waiting for the next batch
        final ArrayDeque<Integer> sizes = new ArrayDeque<>();                 // and what each of them weighs
        int pendingBytes, dropped;                                            // guarded by pending
        boolean flushing;                                                     // a batch is already on the handler
        double tokens = BURST; long tokensAt = SystemClock.elapsedRealtime();  // the send rate, guarded by this Link
        volatile boolean opened;                                              // the handshake is through
        Runnable pinger, watchdog;                                            // main thread only
        Link(long token, String host, int port, String pingUid) {
            this.token = token; this.host = host; this.port = port; this.pingUid = pingUid;
        }
    }

    /* An answer the page gets a fixed code for: the message never leaves this file. */
    private static final class Refused extends Exception {
        final String code;
        Refused(String code) { super(code); this.code = code; }
    }

    /* What a picked client certificate came to: read and checked before anything of it is kept. */
    private static final class Client {
        final byte[] p12; final String password; final JSObject summary;
        Client(byte[] p12, String password, JSObject summary) { this.p12 = p12; this.password = password; this.summary = summary; }
    }

    /* ---------- the page's calls (js/native.js: MB.native.tak) ---------- */

    @PluginMethod
    public void state(PluginCall call) {
        work(call, () -> { ensureLoaded(); call.resolve(stateObject()); });
    }

    // A page that asks for one connection after another gets as far as ten in ten seconds.
    private synchronized boolean allowConnect() {
        long now = SystemClock.elapsedRealtime();
        links = Math.min(LINK_BURST, links + (now - linksAt) * LINK_RATE / 1000.0);
        linksAt = now;
        if (links < 1) return false;
        links -= 1;
        return true;
    }

    private interface Body { void run() throws Refused; }

    /* Work off the main thread, on files the user picked: a failure of any kind is one of the page's own codes, and
     * the call is always answered (a library that throws where it says it does not must not take the app with it). */
    private void work(PluginCall call, Body body) {
        try {
            io.execute(() -> {
                try { body.run(); }
                catch (Refused e) { fail(call, e.code); }
                catch (Throwable t) { fail(call, "bad_file"); }
            });
        } catch (RuntimeException e) {
            fail(call, "bad_file");                           // the plugin is going away
        }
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
        work(call, () -> {
            ensureLoaded();
            // "gone": the file the password is for is no longer held — it was never picked, or the five minutes or
            // the five tries ran out, or it was forgotten. ("expired" says that a certificate has expired, nothing
            // else.) Every call runs on the one io thread, so however many the page makes at once, each sees what the
            // one before it left: the fifth wrong password drops the file and the rest are told it is gone.
            Held h = held;
            if (h == null || !h.kind.equals(kind) || System.currentTimeMillis() - h.at > HELD_MS) { held = null; throw new Refused("gone"); }
            try {
                if ("client".equals(kind)) takeClient(h.bytes, password); else takeCa(h.bytes, password);
            } catch (Refused e) {
                if (++h.tries >= MAX_TRIES) held = null;       // five wrong passwords and the file is picked again
                throw e;
            }
            held = null;                                      // (the password itself is used once and kept nowhere)
            ok(call, stateObject());
        });
    }

    // Everything of the server goes: the link, the certificates, the key they were kept under, and the fingerprints.
    @PluginMethod
    public void forget(PluginCall call) {
        close(link, "CLOSED", null);
        main.post(this::closeDialog);
        work(call, () -> {
            ensureLoaded();
            clientP12 = null; clientPassword = ""; clientSummary = null; clientOnDisk = false;
            caCerts = new ArrayList<>();
            synchronized (pins) { pins.clear(); }
            held = null;
            synchronized (refused) { refused.clear(); }
            store = new JSONObject();
            storeFile().delete();
            new File(storeFile().getPath() + ".tmp").delete();
            try {
                KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
                ks.load(null);
                if (ks.containsAlias(KEY_ALIAS)) ks.deleteEntry(KEY_ALIAS);   // the next certificate gets a new key
            } catch (Exception e) { /* nothing was kept under it */ }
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
        // asked before anything is closed: a page asking for one connection after another leaves the one that works
        if (!allowConnect()) {
            ok(call);
            JSObject st = new JSObject();
            st.put("state", "closed");
            st.put("code", "FAILED");
            main.post(() -> status(token, st));
            return;
        }
        final Link l = new Link(token, host, port, hex(16) + "-ping");
        close(link, null, null);   // one link per app: the one it replaces reports nothing
        link = l;
        ok(call);
        try {
            io.execute(() -> {
                try {
                    ensureLoaded();
                    if (l.closed.get()) return;
                    if (paused) { close(l, "BACKGROUND", null); return; }   // asked for while the app is not in front
                    if (clientP12 == null || clientSummary == null || caCerts.isEmpty()) { close(l, "NO_CERT", null); return; }
                    if (clientSummary.optLong("validTo", 0) <= System.currentTimeMillis()) { close(l, "CLIENT_CERT_EXPIRED", null); return; }
                    SSLContext ctx = context();
                    Thread thread = new Thread(() -> run(l, ctx), "gengis-tak");
                    thread.setDaemon(true);
                    thread.start();
                } catch (Throwable x) {
                    close(l, "NO_CERT", null);                              // the stored certificate would not open
                }
            });
        } catch (RuntimeException e) {
            close(l, "FAILED", null);
        }
    }

    // The page's own token, or a newer one (a connect this refused left the page counting on past the open link).
    @PluginMethod
    public void disconnect(PluginCall call) {
        Double t = call.getDouble("token");
        Link l = link;
        if (l != null && okToken(t) && (long) (double) t >= l.token) close(l, "CLOSED", null);
        call.resolve();
    }

    // The server certificate seen at the last refused handshake for that address, shown for the user to compare.
    @PluginMethod
    public void confirmPin(PluginCall call) {
        String host = call.getString("host", "");
        Integer port = call.getInt("port");
        if (host == null || host.isEmpty() || port == null || port < 1 || port > 65535) { fail(call, "bad_request"); return; }
        final String at = pinKey(host, port);
        final JSObject peer;
        synchronized (refused) { peer = refused.get(at); }
        if (peer == null) { fail(call, "nothing_to_confirm"); return; }
        if (busy()) { canceled(call); return; }
        final String pinned;
        synchronized (pins) { pinned = pins.get(at); }
        main.post(() -> askPin(call, at, peer, pinned));
    }

    @PluginMethod
    public void send(PluginCall call) {
        Link l = link;
        Double t = call.getDouble("token");
        if (l == null || !okToken(t) || l.token != (long) (double) t || l.closed.get() || l.out == null) { fail(call, "closed"); return; }
        if (!allow(l)) { fail(call, "rate"); return; }         // charged before the event is read: a flood of bad
        JSObject wire = call.getObject("wire");                // ones costs the same as a flood of good ones
        byte[] bytes;
        try { bytes = event(wire, System.currentTimeMillis()).getBytes(StandardCharsets.UTF_8); }
        catch (Refused e) { fail(call, e.code); return; }
        if (bytes.length > MAX_SEND) { fail(call, "too_large"); return; }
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
        if (busy()) { canceled(call); return; }   // one dialog or picker at a time: the one already open stands
        pickCall = call;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        try { startActivityForResult(call, intent, "picked"); }
        catch (Exception e) { pickCall = null; fail(call, "bad_request"); }
    }

    // The picker's answer. The call is null when the activity was re-created while it was open and Capacitor could
    // not bring the call back; there is nothing to answer then, and the page asks again.
    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == pickCall) pickCall = null;
        if (call == null) return;
        Uri uri = result == null || result.getData() == null ? null : result.getData().getData();
        if (uri == null) { canceled(call); return; }
        final boolean isPackage = "importPackage".equals(call.getMethodName());
        final String kind = call.getString("kind", "");
        work(call, () -> {
            ensureLoaded();
            final byte[] bytes = read(uri, isPackage ? PKG_TOTAL : MAX_CERT);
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
                throw e;
            }
        });
    }

    // The bytes of a file the user picked, up to a limit; one byte more and it is refused.
    private byte[] read(Uri uri, int max) throws Refused {
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) throw new Refused("bad_file");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) {
                if (out.size() + n > max) throw new Refused("too_large");
                out.write(buf, 0, n);
            }
            return out.toByteArray();
        } catch (IOException | RuntimeException e) {
            throw new Refused("bad_file");                    // gone, no longer readable, or no provider for it
        }
    }

    /* ---------- the connection package: config.pref and the two .p12 files beside it ---------- */

    private JSObject readPackage(byte[] zip) throws Refused {
        Map<String, byte[]> entries = unzip(zip);
        byte[] pref = null;
        for (Map.Entry<String, byte[]> e : entries.entrySet()) {
            if (base(e.getKey()).equalsIgnoreCase("config.pref")) { pref = e.getValue(); break; }
        }
        if (pref == null || pref.length > MAX_PREF) throw new Refused("bad_file");
        Map<String, String> pairs = prefEntries(new String(pref, StandardCharsets.UTF_8));
        String connect = pairs.get("connectString0");
        if (connect == null) throw new Refused("bad_file");
        // a pin for this address is kept: a new package for a server whose certificate has changed is still asked about
        String[] parts = connect.split(":");
        if (parts.length < 3 || !"ssl".equalsIgnoreCase(parts[2].trim())) throw new Refused("not_tls");
        String host = parts[0].trim();
        int port;
        try { port = Integer.parseInt(parts[1].trim()); } catch (NumberFormatException e) { throw new Refused("bad_file"); }
        if (host.isEmpty() || port < 1 || port > 65535 || !(isIp(host) || HOSTNAME.matcher(host).matches())) throw new Refused("bad_file");
        byte[] client = named(entries, pairs.get("certificateLocation0"));
        byte[] ca = named(entries, pairs.get("caLocation0"));
        if (client == null || ca == null) throw new Refused("bad_file");
        // Both files are read and checked before either is kept: a package that is half right changes nothing. It
        // carries its own passwords, so nothing here is ever asked of the user.
        final List<X509Certificate> cas;
        final Client got;
        try {
            cas = parseCa(ca, pairs.get("caPassword0"));
            got = parseClient(client, pairs.get("clientPassword0"));
        } catch (Refused e) {
            throw new Refused("need_password".equals(e.code) ? "bad_password" : e.code);
        }
        storeCa(cas);
        storeClient(got);
        String name = pairs.get("description0");
        JSObject o = new JSObject();
        o.put("ok", true);
        o.put("host", host);
        o.put("port", port);
        o.put("name", name == null ? "" : cut(name.trim(), MAX_NAME));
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
        } catch (IOException | RuntimeException e) {
            throw new Refused("bad_file");
        }
        return out;
    }

    /* config.pref, as <entry key="connectString0" class="class java.lang.String">1.2.3.4:8089:ssl</entry>. Read in
     * one pass over the text (no pattern that could be made to run away on a crafted file), the first entry of each
     * name winning; a value's five entities and numeric references are decoded, so a password with "&" in it works. */
    private static Map<String, String> prefEntries(String pref) {
        Map<String, String> out = new HashMap<>();
        for (int i = 0; i < pref.length(); ) {
            int at = pref.indexOf("<entry", i);
            if (at < 0) break;
            // every entry is read within the text up to the next one, so a file of nothing but unfinished entries
            // costs no more than its length
            int next = pref.indexOf("<entry", at + 6);
            int stop = next < 0 ? pref.length() : next;
            int gt = find(pref, ">", at, stop);
            if (gt > at && pref.charAt(gt - 1) == '/') { i = gt + 1; continue; }   // <entry .../>: it holds nothing
            int end = gt < 0 ? -1 : find(pref, "</entry>", gt, stop);
            if (end < 0) { i = stop; continue; }
            String tag = pref.substring(at, gt);
            int k = tag.indexOf("key=\""), q = k < 0 ? -1 : tag.indexOf('"', k + 5);
            if (q > 0) {
                // the value as it stands: a password may begin or end with a space, and trimming would break it
                String key = tag.substring(k + 5, q), value = unescape(pref.substring(gt + 1, end));
                if (key.length() <= 64 && !value.isEmpty() && !out.containsKey(key)) out.put(key, value);
            }
            i = end + 8;
        }
        return out;
    }

    // The first <what> at or after `from` and wholly before `to`, looked for in that stretch and no further.
    private static int find(String s, String what, int from, int to) {
        for (int i = Math.max(0, from), last = to - what.length(); i <= last; i++) if (s.startsWith(what, i)) return i;
        return -1;
    }

    // The five named entities and numeric references; anything else is left as it stands.
    private static String unescape(String s) {
        if (s.indexOf('&') < 0) return s;
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            int semi = c != '&' ? -1 : s.indexOf(';', i + 1);
            if (semi < 0 || semi - i > 10) { b.append(c); continue; }
            String name = s.substring(i + 1, semi);
            String one = "amp".equals(name) ? "&" : "lt".equals(name) ? "<" : "gt".equals(name) ? ">"
                : "quot".equals(name) ? "\"" : "apos".equals(name) ? "'" : null;
            if (one == null && name.length() > 1 && name.charAt(0) == '#') {
                try {
                    int n = name.charAt(1) == 'x' || name.charAt(1) == 'X'
                        ? Integer.parseInt(name.substring(2), 16) : Integer.parseInt(name.substring(1));
                    if (n > 0 && n <= 0x10FFFF) one = new String(Character.toChars(n));
                } catch (Exception e) { /* left as it stands */ }
            }
            if (one == null) { b.append(c); continue; }
            b.append(one);
            i = semi;
        }
        return b.toString();
    }

    private static byte[] named(Map<String, byte[]> entries, String location) {
        if (location == null) return null;
        String want = base(location.trim());
        for (Map.Entry<String, byte[]> e : entries.entrySet()) if (base(e.getKey()).equalsIgnoreCase(want)) return e.getValue();
        return null;
    }

    private static String base(String name) {
        String s = name.replace('\\', '/');
        int cut = s.lastIndexOf('/');
        return cut < 0 ? s : s.substring(cut + 1);
    }

    /* ---------- the certificates ---------- */

    private void takeClient(byte[] data, String password) throws Refused {
        storeClient(parseClient(data, password));
    }

    private void takeCa(byte[] data, String password) throws Refused {
        storeCa(parseCa(data, password));
    }

    /* A client .p12: a key and the certificate that goes with it. A password of null means "try the ones it usually
     * is" (none, then TAK's own documented default) and ask for one only when neither opens the file. Only a .p12 is
     * read here: Android has no reader for a key in a PEM file, so anything that is not DER is refused at once rather
     * than asking for a password that would never open it. */
    private Client parseClient(byte[] data, String password) throws Refused {
        if (!der(data)) throw new Refused("bad_file");
        String[] tries = passwords(password);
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
        return new Client(data, used, summary(cert));
    }

    private void storeClient(Client c) {
        clientP12 = c.p12;
        clientPassword = c.password;
        clientSummary = c.summary;
        saveClient();
    }

    // A CA file: a truststore .p12, or certificates as PEM or DER. Only the certificate authorities in it are kept;
    // they, and nothing else, become the trust anchors of every connection.
    private List<X509Certificate> parseCa(byte[] data, String password) throws Refused {
        List<X509Certificate> found = new ArrayList<>();
        if (text(data).contains("-----BEGIN CERTIFICATE-----")) {
            found = certificates(data);
        } else if (!der(data)) {
            throw new Refused("bad_file");
        } else {
            String[] tries = passwords(password);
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
        List<X509Certificate> cas = onlyCas(found);
        if (cas.isEmpty()) throw new Refused("bad_file");
        return cas;
    }

    private void storeCa(List<X509Certificate> cas) {
        caCerts = cas;
        saveCa();
    }

    // The certificate authorities of a list, each once: those and nothing else are kept, trusted and shown.
    private static List<X509Certificate> onlyCas(List<X509Certificate> found) {
        List<X509Certificate> cas = new ArrayList<>();
        for (X509Certificate c : found) if (c.getBasicConstraints() >= 0 && !has(cas, c)) cas.add(c);
        return cas;
    }

    private static boolean has(List<X509Certificate> list, X509Certificate c) {
        for (X509Certificate x : list) if (x.equals(c)) return true;
        return false;
    }

    /* The passwords to try on a file: none of its own means the ones it usually is (no password, then TAK's own
     * documented default); one from a connection package is tried as it stands and then without the spaces around
     * it, since a file written by hand may carry either. */
    private static String[] passwords(String given) {
        if (given == null) return new String[] { "", DEFAULT_PASSWORD };
        String trimmed = given.trim();
        return given.equals(trimmed) ? new String[] { given } : new String[] { given, trimmed };
    }

    // DER, as every .p12 and every binary certificate begins: a SEQUENCE.
    private static boolean der(byte[] data) {
        return data.length > 8 && (data[0] & 0xff) == 0x30;
    }

    private static KeyStore p12(byte[] data, String password) throws Refused {
        try {
            KeyStore ks = KeyStore.getInstance("PKCS12");
            ks.load(new ByteArrayInputStream(data), password.toCharArray());
            return ks;
        } catch (IOException e) {
            throw new Refused("bad_password");   // a .p12 whose MAC does not verify, or no .p12 at all
        } catch (GeneralSecurityException | RuntimeException e) {
            throw new Refused("bad_file");        // (a reader that throws something it does not declare)
        }
    }

    private static List<X509Certificate> certificates(byte[] data) {
        List<X509Certificate> out = new ArrayList<>();
        try {
            CertificateFactory f = CertificateFactory.getInstance("X.509");
            for (java.security.cert.Certificate c : f.generateCertificates(new ByteArrayInputStream(data))) {
                if (c instanceof X509Certificate) out.add((X509Certificate) c);
            }
        } catch (CertificateException | RuntimeException e) {
            return new ArrayList<>();
        }
        return out;
    }

    private static String text(byte[] data) {
        return new String(data, 0, Math.min(data.length, 4096), StandardCharsets.ISO_8859_1);
    }

    /* ---------- what is kept, and where ---------- */

    private File storeFile() { return new File(getContext().getNoBackupFilesDir(), STORE); }

    private synchronized void ensureLoaded() {
        if (loaded) return;
        loaded = true;
        store = readStore();
        String client = store.optString("client", "");
        if (!client.isEmpty()) {
            String json = decrypt(client);   // null where the key is gone: the page is told of no certificate at all
            if (json != null) {
                try {
                    JSONObject o = new JSONObject(json);
                    clientP12 = Base64.decode(o.optString("p12"), Base64.NO_WRAP);
                    clientPassword = o.optString("password", "");
                    clientSummary = new JSObject(store.optString("clientSummary", "{}"));
                    clientOnDisk = true;
                } catch (Exception e) {
                    clientP12 = null; clientSummary = null; clientOnDisk = false;
                }
            }
        }
        String ca = store.optString("ca", "");
        if (!ca.isEmpty()) caCerts = onlyCas(certificates(ca.getBytes(StandardCharsets.ISO_8859_1)));
        JSONObject kept = store.optJSONObject("pins");
        if (kept != null) {
            synchronized (pins) {
                for (Iterator<String> it = kept.keys(); it.hasNext(); ) { String k = it.next(); pins.put(k, kept.optString(k)); }
            }
        }
    }

    private JSONObject readStore() {
        File f = storeFile();
        try {
            if (!f.isFile() || f.length() > MAX_STORE) return new JSONObject();
            byte[] all = new byte[(int) f.length()];
            try (InputStream in = new FileInputStream(f)) {
                for (int off = 0, n; off < all.length && (n = in.read(all, off, all.length - off)) > 0; ) off += n;
            }
            return new JSONObject(new String(all, StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    // Written whole or not at all: a file half written by a phone that was switched off is no store.
    private boolean writeStore() {
        File f = storeFile(), tmp = new File(f.getPath() + ".tmp");
        try {
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(store.toString().getBytes(StandardCharsets.UTF_8));
                out.getFD().sync();
            }
            if (tmp.renameTo(f)) return true;
        } catch (Exception e) { /* the store stays as it was */ }
        tmp.delete();
        return false;
    }

    private void put(String key, String value) {
        try { store.put(key, value); } catch (JSONException e) { /* a string is always a value */ }
    }

    // The client's .p12 and the password it opens with, under a key that never leaves Android's keystore. Where that
    // is not to be had they stay in this process only, and the page is told so (kept: false).
    private void saveClient() {
        try {
            JSONObject rec = new JSONObject();
            rec.put("p12", Base64.encodeToString(clientP12, Base64.NO_WRAP));
            rec.put("password", clientPassword);
            put("client", encrypt(rec.toString()));
            put("clientSummary", clientSummary.toString());
            clientOnDisk = writeStore();          // kept only once it really is on disk
            return;
        } catch (Exception e) {
            store.remove("client");
            store.remove("clientSummary");
        }
        clientOnDisk = false;
        writeStore();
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
        put("ca", pem.toString());
        writeStore();
    }

    // Which server a fingerprint belongs to: 'host:port', the host in lower case, so that a name typed "TakServer"
    // and one typed "takserver" are the same server (electron/tak.js keys them the same way).
    private static String pinKey(String host, int port) {
        return (host == null ? "" : host.toLowerCase(java.util.Locale.ROOT)) + ":" + port;
    }

    private void savePins() {
        JSONObject o = new JSONObject();
        synchronized (pins) {
            for (Map.Entry<String, String> e : pins.entrySet()) {
                try { o.put(e.getKey(), e.getValue()); } catch (JSONException x) { /* not reached */ }
            }
        }
        try { store.put("pins", o); } catch (JSONException e) { /* not reached */ }
        writeStore();
    }

    /* The key the client's file is kept under. It is made where something is really being stored (make: true) and
     * nowhere else: a device that has no TAK certificate - which is most of them - never gets a key in its keystore
     * for an app it only ever drew maps with, and after Forget nothing puts one back until a certificate is
     * imported again. Reading answers null where there is none: whatever was kept under it cannot be read anyway. */
    private static SecretKey key(boolean make) throws GeneralSecurityException, IOException {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(KEY_ALIAS, null)).getSecretKey();
        if (!make) return null;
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
        c.init(Cipher.ENCRYPT_MODE, key(true));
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
            SecretKey k = key(false);
            if (k == null) return null;   // no key: what was kept under it could not be read either way
            byte[] all = Base64.decode(b, Base64.NO_WRAP);
            int n = all[0];
            Cipher c = Cipher.getInstance("AES/GCM/NoPadding");
            c.init(Cipher.DECRYPT_MODE, k, new GCMParameterSpec(128, all, 1, n));
            return new String(c.doFinal(all, 1 + n, all.length - 1 - n), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return null;
        }
    }

    // What the page is told; the one call it makes at every start. It reads what is stored and nothing else: no
    // keystore key is made or asked for here (electron/tak.js keeps to the same rule with safeStorage).
    private JSObject stateObject() {
        JSObject o = new JSObject();
        o.put("client", clientSummary == null ? JSONObject.NULL : clientSummary);   // null, not a missing key
        JSArray ca = new JSArray();
        for (X509Certificate c : caCerts) ca.put(summary(c));
        o.put("ca", ca);
        o.put("kept", clientOnDisk);   // false while it is held for this session only, and while there is none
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
        // 15 s for everything up to an open link: looking the name up, connecting and the handshake. The socket is
        // closed from here, off the main thread, so a server that answers nothing cannot leave the link hanging.
        main.post(() -> {
            if (l.closed.get() || l.opened) return;
            l.watchdog = () -> { if (!l.opened) close(l, "TIMEOUT", null); };
            main.postDelayed(l.watchdog, CONNECT_TIMEOUT);
        });
        try {
            // TLS is layered over a plain socket of our own, so that closing the link can close that one: closing a
            // plain socket writes nothing and returns at once, wherever it is done, and it frees a thread stuck in a
            // read or a write straight away. Handing the name to createSocket also lets Android set SNI itself.
            Socket p = new Socket();
            l.plain = p;
            if (l.closed.get()) { quietly(l); return; }
            long deadline = System.currentTimeMillis() + CONNECT_TIMEOUT;   // 15 s for the connection and the handshake
            p.connect(new InetSocketAddress(l.host, l.port), CONNECT_TIMEOUT);
            p.setKeepAlive(true);
            p.setTcpNoDelay(true);
            SSLSocket s = (SSLSocket) ctx.getSocketFactory().createSocket(p, l.host, l.port, true);
            l.sock = s;
            if (l.closed.get()) { quietly(l); return; }
            s.setSoTimeout((int) Math.max(1000, deadline - System.currentTimeMillis()));
            s.setEnabledProtocols(modern(s.getSupportedProtocols()));
            if (!isIp(l.host)) {                      // SNI: Android sets it from the name above too, this says so
                try {
                    SSLParameters params = s.getSSLParameters();
                    List<SNIServerName> names = new ArrayList<>();
                    names.add(new SNIHostName(l.host));
                    params.setServerNames(names);
                    s.setSSLParameters(params);
                } catch (Exception e) { /* no SNI for this name: the handshake goes on without it */ }
            }
            s.startHandshake();
            java.security.cert.Certificate[] chain = s.getSession().getPeerCertificates();
            if (chain.length == 0 || !(chain[0] instanceof X509Certificate)) { close(l, "FAILED", null); return; }
            X509Certificate peer = (X509Certificate) chain[0];
            String fp = fingerprint(peer);
            String at = pinKey(l.host, l.port);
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
            if (paused) { close(l, "BACKGROUND", null); return; }   // the app went away during the handshake
            synchronized (refused) { refused.remove(at); }          // this certificate is settled: nothing to confirm
            s.setSoTimeout(0);
            l.out = s.getOutputStream();
            l.opened = true;
            final JSObject st = new JSObject();
            st.put("state", "open");
            st.put("peer", peer(peer));
            st.put("pinned", pin != null);
            // through the same handler every "closed" goes through, so the page cannot be told "closed" before "open"
            main.post(() -> {
                if (l.watchdog != null) { main.removeCallbacks(l.watchdog); l.watchdog = null; }
                if (l.closed.get()) return;
                status(l.token, st);
            });
            reader(l, s.getInputStream());
            close(l, "CLOSED", null);
        } catch (Throwable t) {
            String why = code(t, l.opened);
            // the server's certificate was seen and refused on its own account: what was kept for confirmPin is
            // about this handshake, not the last one (a network failure leaves it as it was)
            if ("UNTRUSTED".equals(why) || "SERVER_CERT_EXPIRED".equals(why)) {
                synchronized (refused) { refused.remove(pinKey(l.host, l.port)); }
            }
            close(l, why, null);
        }
    }

    // TLS 1.2 and up only.
    private static String[] modern(String[] supported) {
        List<String> out = new ArrayList<>();
        for (String p : supported) if ("TLSv1.2".equals(p) || "TLSv1.3".equals(p)) out.add(p);
        if (out.isEmpty()) Collections.addAll(out, "TLSv1.2");
        return out.toArray(new String[0]);
    }

    /* Whole events out of the bytes of the stream, one byte at a time, so that where a read happens to end never
     * matters. Outside an event it looks for <event followed by a space, a / or a >; it reads a tag to its > with
     * quoted values skipped, counts the <event> elements it opens, and ends the event at </event> (whitespace before
     * the > allowed). A self-closing <event/> opens nothing: at the top it is one whole event, inside another it is
     * neither a start nor an end. Comments and CDATA inside an event are skipped, so an <event in either of them is
     * text. A declaration <?xml?> while an event is open is a boundary: that event was never finished, so it is
     * dropped and counted. Anything over the size limit, an unclosed quote, comment or CDATA included, is dropped and
     * counted too, and the reading then waits for the next declaration or for an <event with a uid, so that the
     * middle of a huge event cannot be read as one. Text between events is thrown away. */
    private static final class Frames {
        static final int OUT = 0, TOK = 1, TAG = 2, CLOSE = 3, COMMENT = 4, CDATA = 5, PI = 6, TEXT = 7;
        byte[] buf = new byte[8192];
        int len;                  // the bytes held: the event being read, or what has come since the last <
        int depth;                // <event> elements open
        int state = OUT;
        final byte[] tok = new byte[8];
        int tokLen;               // the name after a <, as far as it is known
        boolean event;            // the tag being read is an <event ...>
        boolean delim;            // "<event" is read: the next byte says whether the name ends there
        char quote;               // inside an attribute's value
        boolean slash;            // the byte before was a /
        int match;                // how much of -->, ]]> or ?> has come
        int head;                 // and of "xml" after a <?
        boolean xml;
        boolean resync;           // after a drop: wait for a declaration or an <event with a uid

        void put(byte b) {
            if (len == buf.length) {
                byte[] bigger = new byte[Math.min(buf.length * 2, MAX_EVENT + 8)];
                if (bigger.length == buf.length) return;   // at the limit: the caller drops it on the next check
                System.arraycopy(buf, 0, bigger, 0, len);
                buf = bigger;
            }
            buf[len++] = b;
        }

        void tag(boolean isEvent) {
            state = TAG; event = isEvent; delim = isEvent; quote = 0; slash = false;
        }

        // Back to looking for the next event, keeping nothing of what was being read.
        void reset(boolean waitForStart) {
            len = 0; depth = 0; state = OUT; tokLen = 0; quote = 0; slash = false; event = false; delim = false;
            match = 0;
            if (waitForStart) resync = true;
        }

        boolean hasUid() {
            for (int i = 0; i + 4 <= len; i++) {
                if (buf[i] == 'u' && buf[i + 1] == 'i' && buf[i + 2] == 'd' && buf[i + 3] == '=') return true;
            }
            return false;
        }
    }

    private void reader(Link l, InputStream in) throws IOException {
        byte[] buf = new byte[16384];
        Frames f = new Frames();
        for (int n; (n = in.read(buf)) > 0; ) {
            if (l.closed.get()) return;
            feed(l, f, buf, n);
        }
    }

    private void feed(Link l, Frames f, byte[] data, int n) {
        for (int i = 0; i < n; i++) {
            final byte b = data[i];
            if (f.state == Frames.OUT) {
                if (b != '<') continue;                       // text between events
                f.len = 0; f.tokLen = 0; f.state = Frames.TOK;
                f.put(b);
                continue;
            }
            f.put(b);
            if (f.len > MAX_EVENT) {                          // too big, or a quote, comment or CDATA never closed
                if (f.depth > 0 || f.event) dropped(l, 1);
                f.reset(f.depth > 0 || f.event);
                continue;
            }
            switch (f.state) {
                case Frames.TOK: {
                    if (f.tokLen < f.tok.length) f.tok[f.tokLen++] = b;
                    byte first = f.tok[0];
                    // A name that is not event's: this byte is part of an ordinary tag and is read as one — it may
                    // be the tag's own > (<e>, </ev>, <!x>, <>), which must not be looked for a second time.
                    if (first == '?') {
                        if (f.depth > 0) { dropped(l, 1); f.reset(true); }   // a declaration inside an event
                        f.state = Frames.PI; f.match = 0; f.head = 0; f.xml = true;
                    } else if (f.resync && first != 'e') {
                        f.reset(true);   // starting again: only a declaration or an <event counts, and nothing is
                                         // entered that would be read to an end of its own (a comment, CDATA, a tag)
                    } else if (first == '!') {
                        if (f.tokLen >= 3 && f.tok[1] == '-' && f.tok[2] == '-') { f.state = Frames.COMMENT; f.match = 0; }
                        else if (is(f.tok, "![CDATA[") && f.tokLen >= 8) { f.state = Frames.CDATA; f.match = 0; }
                        else if (b == '>' || f.tokLen >= 8) { f.tag(false); tagByte(l, f, b); }
                    } else if (first == '/') {
                        if (!starts(f.tok, f.tokLen, "/event")) { f.tag(false); tagByte(l, f, b); }
                        else if (f.tokLen == 6) { f.state = Frames.CLOSE; }
                    } else if (!starts(f.tok, f.tokLen, "event")) {
                        if (f.resync) f.reset(true); else { f.tag(false); tagByte(l, f, b); }
                    } else if (f.tokLen == 5) {
                        f.tag(true);
                    }
                    break;
                }
                case Frames.TAG: {
                    tagByte(l, f, b);
                    break;
                }
                case Frames.CLOSE: {
                    if (b == ' ' || b == '\t' || b == '\n' || b == '\r') break;
                    if (b != '>') { f.tag(false); break; }                   // </eventually>
                    if (f.depth > 0 && --f.depth == 0) deliver(l, f); else done(f);
                    break;
                }
                case Frames.COMMENT: {
                    if (b == '-') { if (f.match < 2) f.match++; }
                    else if (b == '>' && f.match >= 2) { f.match = 0; done(f); }
                    else f.match = 0;
                    break;
                }
                case Frames.CDATA: {
                    if (b == ']') { if (f.match < 2) f.match++; }
                    else if (b == '>' && f.match >= 2) { f.match = 0; done(f); }
                    else f.match = 0;
                    break;
                }
                case Frames.PI: {
                    boolean after = f.match == 1;
                    f.match = b == '?' ? 1 : 0;
                    if (b == '>' && after) {
                        if (f.xml) f.resync = false;                         // a declaration: a place to start again
                        done(f);
                        break;
                    }
                    if (f.head < 3) { if (b != "xml".charAt(f.head)) f.xml = false; f.head++; }
                    break;
                }
                default: {                                                   // TEXT, inside an event
                    if (b == '<') { f.state = Frames.TOK; f.tokLen = 0; }
                }
            }
        }
    }

    /* One byte of a tag: quoted values are skipped, and the > at the end says what the tag was. Reached from TAG,
     * and from TOK for the byte that showed the name was not event's. */
    private void tagByte(Link l, Frames f, byte b) {
        if (f.delim) {                                // <events ...> is not an event
            f.delim = false;
            if (!(b == ' ' || b == '\t' || b == '\n' || b == '\r' || b == '/' || b == '>')) f.event = false;
        }
        if (f.quote != 0) { if (b == f.quote) f.quote = 0; return; }
        if (b == '"' || b == '\'') { f.quote = (char) b; return; }
        if (b != '>') { f.slash = b == '/'; return; }
        if (!f.event) { done(f); return; }
        if (f.slash) {                                // <event ... />
            if (f.depth == 0) {
                if (!f.resync || f.hasUid()) deliver(l, f); else f.reset(true);
            } else {
                f.state = Frames.TEXT;                // nested: it neither starts nor ends an event
            }
            return;
        }
        if (f.depth > 0) { f.depth++; f.state = Frames.TEXT; return; }
        if (f.resync && !f.hasUid()) { f.reset(true); return; }   // not an event this can use
        f.depth = 1; f.resync = false; f.state = Frames.TEXT;
    }

    // The end of something that was not an event: on with the event that holds it, or with looking for the next one.
    private static void done(Frames f) {
        if (f.depth > 0) { f.state = Frames.TEXT; return; }
        f.state = Frames.OUT;
        f.len = 0;
    }

    private void deliver(Link l, Frames f) {
        queue(l, new String(f.buf, 0, f.len, StandardCharsets.UTF_8), f.len);
        f.resync = false;
        f.reset(false);
    }

    private static boolean starts(byte[] tok, int len, String what) {
        if (len > what.length()) return false;
        for (int i = 0; i < len; i++) if (tok[i] != what.charAt(i)) return false;
        return true;
    }

    private static boolean is(byte[] tok, String what) {
        for (int i = 0; i < what.length(); i++) if (tok[i] != what.charAt(i)) return false;
        return true;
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

    /* Closing: once only, from any thread. code null closes the link the page replaced, which reports nothing. The
     * flag is set here and now, so nothing else uses the link, and the plain socket under the TLS one goes with it,
     * which is what frees a thread waiting on the network. The TLS socket itself is closed on a thread of its own,
     * since closing it may want to write a last message and the main thread may not (handleOnPause closes links). */
    private void close(Link l, String code, JSObject peer) {
        if (l == null || !l.closed.compareAndSet(false, true)) return;
        if (link == l) link = null;
        plainly(l);
        offMain(() -> quietly(l));
        l.writer.shutdownNow();
        main.post(() -> {
            if (l.pinger != null) { main.removeCallbacks(l.pinger); l.pinger = null; }
            if (l.watchdog != null) { main.removeCallbacks(l.watchdog); l.watchdog = null; }
            flush(l);
            if (code == null) return;
            JSObject st = new JSObject();
            st.put("state", "closed");
            st.put("code", code);
            if (peer != null) st.put("peer", peer);
            status(l.token, st);
        });
    }

    // A thread of its own each time, so that one close which does not come back holds up no other.
    private static void offMain(Runnable r) {
        try {
            Thread t = new Thread(r, "gengis-tak-close");
            t.setDaemon(true);
            t.start();
        } catch (Throwable e) {
            /* the plain socket is closed already: nothing is left open on the network */
        }
    }

    // The socket under the TLS one: closing it writes nothing, so it is safe on any thread, the main one included.
    private static void plainly(Link l) {
        Socket p = l.plain;
        if (p != null) try { p.close(); } catch (Exception e) { /* closed already */ }
    }

    private static void quietly(Link l) {
        plainly(l);
        SSLSocket s = l.sock;
        if (s != null) try { s.close(); } catch (Exception e) { /* closed already, or closing wrote nothing */ }
    }

    /* Why a connection ended, by the kind of failure alone: no message of it ever reaches the page or a log. A
     * certificate the server did not accept is said so even after the link was open, since with TLS 1.3 the server's
     * alert about it arrives after the handshake; any other failure of an open link is the connection breaking. */
    private static String code(Throwable t, boolean opened) {
        // what was thrown, before anything that was said: the whole chain, expiry first and then the chain itself
        boolean untrusted = false;
        Throwable c = t;
        for (int hop = 0; c != null && hop < 8; hop++) {
            if (c instanceof CertificateExpiredException) return "SERVER_CERT_EXPIRED";
            if (c instanceof java.security.cert.CertPathValidatorException) {
                untrusted = true;
                if (((java.security.cert.CertPathValidatorException) c).getReason()
                    == java.security.cert.CertPathValidatorException.BasicReason.EXPIRED) return "SERVER_CERT_EXPIRED";
            } else if (c instanceof CertificateException) {
                untrusted = true;                                              // not yet valid, a bad signature, ...
            }
            Throwable next = c.getCause();
            if (next == c) break;                                              // (a cause that leads back to itself)
            c = next;
        }
        if (untrusted) return "UNTRUSTED";
        final String said = t instanceof SSLException ? messages(t) : "";
        for (String a : CLIENT_ALERTS) if (said.contains(a)) return "CLIENT_REJECTED";
        if (t instanceof SSLException) {
            if (opened) return "RESET";                                        // a link that was working and broke
            for (String sign : NOT_TLS_SIGNS) if (said.contains(sign)) return "NOT_TLS";
            return "FAILED";                   // a handshake that failed for no reason we can name for the user
        }
        if (t instanceof UnknownHostException) return "NOT_FOUND";
        if (t instanceof ConnectException) return "REFUSED";
        if (t instanceof SocketTimeoutException) return "TIMEOUT";
        if (t instanceof NoRouteToHostException || t instanceof PortUnreachableException) return "UNREACHABLE";
        if (t instanceof SocketException) return "RESET";
        return "FAILED";
    }

    /* Everything the failure and its causes say, as one piece of lower-case text in which _ and : are spaces and no
     * two spaces follow one another, so that "alert: bad_certificate" and "SSLV3_ALERT_BAD_CERTIFICATE" read alike. */
    private static String messages(Throwable t) {
        StringBuilder b = new StringBuilder();
        Throwable c = t;
        for (int hop = 0; c != null && hop < 8; hop++) {
            if (c.getMessage() != null) b.append(c.getMessage()).append(' ');
            Throwable next = c.getCause();
            if (next == c) break;
            c = next;
        }
        StringBuilder out = new StringBuilder(b.length());
        for (int i = 0; i < b.length(); i++) {
            char ch = Character.toLowerCase(b.charAt(i));
            if (ch == '_' || ch == ':' || ch == '\n' || ch == '\r' || ch == '\t') ch = ' ';
            if (ch == ' ' && (out.length() == 0 || out.charAt(out.length() - 1) == ' ')) continue;
            out.append(ch);
        }
        return out.toString();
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
        if (busy()) { canceled(call); return; }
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
                    synchronized (refused) { refused.remove(at); }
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

    // 20 events a second, 40 in a burst, on the clock that does not jump when the time is set.
    private static boolean allow(Link l) {
        synchronized (l) {
            long now = SystemClock.elapsedRealtime();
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
        if (!on) return;
        l.pinger = new Runnable() {
            public void run() {
                if (l.closed.get() || l.pinger != this) return;
                if (l.out != null && l.queued.get() < MAX_BACKLOG) {
                    write(l, ping(l.pingUid, System.currentTimeMillis()).getBytes(StandardCharsets.UTF_8));
                }
                main.postDelayed(this, PING_MS);
            }
        };
        main.postDelayed(l.pinger, PING_MS);
    }

    /* The keepalive: a position-less control event, so that a server which drops quiet clients keeps this one. It
     * is written here and not through event(): t-x-c-t is not a type the page may send, so a ping has its own way
     * out and no page can ask for one. */
    static String ping(String uid, long now) {
        return head(uid, "t-x-c-t", DEFAULT_HOW, now, now + 60000)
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
        // The uid goes out as the page asked for it or not at all: one holding a character XML cannot carry (a
        // control character, a lone surrogate) is refused rather than quietly becoming another uid, or uid="".
        String uid = w.optString("uid", "");
        String type = w.optString("type", ""), how = w.optString("how", "");
        if (!uid.equals(strip(uid)) || !UID_OK.matcher(uid).matches()) throw new Refused("bad_event");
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
         .append("\" hae=\"").append(unknown(w, "hae", true)).append("\" ce=\"").append(unknown(w, "ce", false))
         .append("\" le=\"").append(unknown(w, "le", false)).append("\"/>");
        b.append("<detail>");
        JSONArray detail = w.optJSONArray("detail");
        if (detail != null) {
            int[] nodes = { 0 };
            for (int i = 0; i < detail.length(); i++) node(b, detail.optJSONObject(i), 1, nodes);
        }
        b.append("</detail></event>");
        if (b.length() > MAX_SEND) throw new Refused("too_large");
        return b.toString();
    }

    // A node of <detail>: its name, its own attributes, its text and its children, within the depth and the count.
    private void node(StringBuilder b, JSONObject n, int depth, int[] nodes) throws Refused {
        if (n == null) throw new Refused("bad_event");
        if (depth > MAX_DETAIL_DEPTH || ++nodes[0] > MAX_DETAIL_NODES) throw new Refused("bad_event");
        if (b.length() > MAX_SEND) throw new Refused("too_large");   // nothing more is built once it is past the cap
        String name = n.optString("name", "");
        // nothing of the page's may be read as an event of its own, or change what the names in it mean
        if (!NODE_NAME.matcher(name).matches() || name.equalsIgnoreCase("event")) throw new Refused("bad_event");
        b.append('<').append(name);
        JSONObject attrs = n.optJSONObject("attrs");
        if (attrs != null) {
            for (Iterator<String> it = attrs.keys(); it.hasNext(); ) {
                String k = it.next();
                // (a name with a colon in it, xmlns:x among them, is already none that NODE_NAME takes)
                if (!NODE_NAME.matcher(k).matches() || k.equalsIgnoreCase("xmlns")) throw new Refused("bad_event");
                String v = attrs.isNull(k) ? "" : String.valueOf(attrs.opt(k));
                if (v.length() > MAX_VALUE) throw new Refused("bad_event");
                if (b.length() > MAX_SEND) throw new Refused("too_large");
                b.append(' ').append(k).append("=\"").append(xml(v, true)).append('"');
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

    // A height or an accuracy the page does not know, or one no height or accuracy could be: CoT's own 9999999.0.
    // A height may be below the ellipsoid (signed); an accuracy cannot be less than none at all, and a negative one
    // is no accuracy, so it is unknown too (electron/tak.js does the same).
    private static String unknown(JSObject w, String key, boolean signed) {
        double v = w.optDouble(key, Double.NaN);
        if (w.isNull(key) || Double.isNaN(v) || Double.isInfinite(v) || Math.abs(v) > UNKNOWN) return "9999999.0";
        if (!signed && v < 0) return "9999999.0";
        return num(v, 1);
    }

    /* ---------- the app's own life ---------- */

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        // The app is no longer in front (the file picker and the share sheet do this too): the link goes, and nothing
        // here reopens it, not even a connect the page asks for meanwhile. A call waiting for the picker is untouched,
        // so it still answers when the user comes back. The socket itself is closed off this thread (close()).
        paused = true;
        close(link, "BACKGROUND", null);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        paused = false;   // the page reconnects by itself when it sees the app again
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        close(link, null, null);
        closeDialog();
        held = null;
        io.shutdownNow();
    }

    private boolean busy() { return pinCall != null || pickCall != null; }

    // On the main thread: an open fingerprint dialog goes, and whoever is waiting for it is answered.
    private void closeDialog() {
        if (pinDialog != null) { pinDialog.dismiss(); pinDialog = null; }
        if (pinCall != null) { canceled(pinCall); pinCall = null; }
    }

    /* ---------- small things ---------- */

    private static boolean okToken(Double t) {
        return t != null && !t.isNaN() && !t.isInfinite() && t == Math.floor(t) && t >= 1 && t <= MAX_SAFE;
    }

    // An address rather than a name: no SNI is sent for it, and Android's verifier wants an IP entry in the
    // certificate for it (a bare IPv6 address carries colons and may name a zone; the page never brackets it).
    private static boolean isIp(String host) {
        return IPV4.matcher(host).matches() || (host.indexOf(':') >= 0 && IPV6.matcher(host).matches());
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

    private static String xml(String s) { return xml(s, false); }

    /* XML 1.0: the five entities escaped, and the characters it forbids dropped (a surrogate pair kept whole). In an
     * attribute a tab, a line feed and a carriage return are written as references, since a parser would otherwise
     * hand the reader a space in their place. */
    private static String xml(String s, boolean attr) {
        StringBuilder b = new StringBuilder(s.length() + 16);
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '&') b.append("&amp;");
            else if (c == '<') b.append("&lt;");
            else if (c == '>') b.append("&gt;");
            else if (c == '"') b.append("&quot;");
            else if (c == '\'') b.append("&apos;");
            else if (attr && (c == '\t' || c == '\n' || c == '\r')) b.append("&#").append((int) c).append(';');
            else if (c == '\t' || c == '\n' || c == '\r' || (c >= 0x20 && c <= 0xD7FF) || (c >= 0xE000 && c <= 0xFFFD)) b.append(c);
            else if (Character.isHighSurrogate(c) && i + 1 < s.length() && Character.isLowSurrogate(s.charAt(i + 1))) {
                b.append(c).append(s.charAt(++i));
            }
        }
        return b.toString();
    }

    // The same characters dropped, nothing escaped: for a value that is checked after it has been made writable.
    private static String strip(String s) {
        StringBuilder b = new StringBuilder(s.length());
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\t' || c == '\n' || c == '\r' || (c >= 0x20 && c <= 0xD7FF) || (c >= 0xE000 && c <= 0xFFFD)) b.append(c);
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

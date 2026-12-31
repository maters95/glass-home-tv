package au.glasshome.framesync;

import android.content.Context;
import android.util.Log;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.KeyStore;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Lightweight local HTTP listener on port 18080 inside SyncService so the always-on Frameo
 * can serve /d, /cmd, and /output on the home LAN without requiring a PC or Termux.
 */
final class RelayServer implements Runnable {
    private static final int PORT = 18080;
    private static boolean started;
    private final File dir;

    private RelayServer(File dir) {
        this.dir = dir;
    }

    static synchronized void start(Context context) {
        if (started) return;
        File d = context.getExternalFilesDir(null);
        if (d == null) d = context.getFilesDir();
        started = true;
        Thread t = new Thread(new RelayServer(d), "GHRelay");
        t.setDaemon(true);
        t.start();
    }

    @Override
    public void run() {
        ServerSocket server = null;
        try {
            // Create unbound, enable SO_REUSEADDR, THEN bind: setReuseAddress has no effect
            // once the socket is already bound, so a restart-without-reboot inside the prior
            // connections' TIME_WAIT window could otherwise fail to rebind :PORT.
            server = new ServerSocket();
            server.setReuseAddress(true);
            server.bind(new java.net.InetSocketAddress(PORT));
            Log.i(SyncService.TAG, "relay listening on :" + PORT + " dir=" + dir);
            EventLog.log("relay-start", "port=" + PORT);
            while (true) {
                final Socket client = server.accept();
                // One thread per connection: handle() blocks up to the 10s socket timeout, so serving
                // inline would let one stalled client (or the TV's own /cmd poll) freeze /d for everyone.
                Thread h = new Thread(new Runnable() {
                    @Override public void run() { handle(client); }
                }, "GHRelay-conn");
                h.setDaemon(true);
                h.start();
            }
        } catch (Throwable t) {
            Log.w(SyncService.TAG, "relay stopped: " + t);
            EventLog.error("relay", t);
        } finally {
            if (server != null) {
                try { server.close(); } catch (Exception ignored) { }
            }
            synchronized (RelayServer.class) { started = false; }
        }
    }

    private void handle(Socket sock) {
        try {
            sock.setSoTimeout(10000);
            InputStream in = sock.getInputStream();
            OutputStream out = sock.getOutputStream();

            ByteArrayOutputStream headBuf = new ByteArrayOutputStream();
            int state = 0;
            int b;
            while ((b = in.read()) != -1) {
                headBuf.write(b);
                if (headBuf.size() > 8192) break;
                if ((state == 0 || state == 2) && b == '\r') state++;
                else if ((state == 1 || state == 3) && b == '\n') {
                    state++;
                    if (state == 4) break;
                } else state = 0;
            }
            String headers = headBuf.toString("UTF-8");
            String[] lines = headers.split("\r\n");
            if (lines.length == 0 || lines[0].isEmpty()) return;
            String[] req = lines[0].split(" ");
            if (req.length < 2) return;
            String method = req[0];
            String path = req[1];

            int contentLen = 0;
            for (int i = 1; i < lines.length; i++) {
                String l = lines[i];
                if (l.regionMatches(true, 0, "Content-Length:", 0, 15)) {
                    try { contentLen = Integer.parseInt(l.substring(15).trim()); } catch (Exception ignored) { }
                }
            }

            if ("GET".equals(method) && "/d".equals(path)) {
                byte[] data = readFile(new File(dir, "diag.sh"));
                if (data == null) {
                    respond(out, "404 Not Found", new byte[0]);
                    return;
                }
                respond(out, "200 OK", data);
                EventLog.log("relay-fetch", "from=" + sock.getInetAddress().getHostAddress() + " bytes=" + data.length);
            } else if ("GET".equals(method) && "/cmd".equals(path)) {
                File cmdFile = new File(dir, "shell_cmd.txt");
                byte[] data = new byte[0];
                // The relay serves one thread per connection, so two /cmd requests can run at
                // once. The rename-read-delete uses a single shared temp name, so without
                // serialization concurrent requests clobber each other's in-flight temp and
                // lose or misdeliver a queued command. Serialize the critical section.
                synchronized (RelayServer.class) {
                    if (cmdFile.exists()) {
                        File tmp = new File(dir, "shell_cmd.tmp");
                        if (cmdFile.renameTo(tmp)) {
                            byte[] raw = readFile(tmp);
                            tmp.delete();
                            if (raw != null) data = new String(raw, "UTF-8").trim().getBytes("UTF-8");
                        }
                    }
                }
                respond(out, "200 OK", data);
            } else if ("POST".equals(method) && ("/output".equals(path) || "/report".equals(path))) {
                int max = Math.min(Math.max(0, contentLen), 512 * 1024);
                byte[] body = new byte[max];
                int got = 0;
                while (got < max) {
                    int n = in.read(body, got, max - got);
                    if (n <= 0) break;
                    got += n;
                }
                byte[] actual = got == max ? body : java.util.Arrays.copyOf(body, got);
                writeFile(new File(dir, "shell_output.txt"), actual, false);
                String line = "[" + System.currentTimeMillis() + "] " + new String(actual, "UTF-8") + "\n";
                writeFile(new File(dir, "investigation.txt"), line.getBytes("UTF-8"), true);
                respond(out, "200 OK", "ok".getBytes("UTF-8"));
            } else {
                respond(out, "404 Not Found", new byte[0]);
            }
        } catch (Exception ignored) {
        } finally {
            try { sock.close(); } catch (Exception ignored) { }
        }
    }

    private static void respond(OutputStream out, String status, byte[] body) throws Exception {
        String head = "HTTP/1.1 " + status + "\r\nContent-Type: text/plain\r\nContent-Length: "
                + body.length + "\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes("UTF-8"));
        if (body.length > 0) out.write(body);
        out.flush();
    }

    private static byte[] readFile(File f) {
        if (!f.exists()) return null;
        FileInputStream in = null;
        try {
            in = new FileInputStream(f);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), "UTF-8").replace("\r\n", "\n").getBytes("UTF-8");
        } catch (Exception e) {
            return null;
        } finally {
            if (in != null) { try { in.close(); } catch (Exception ignored) { } }
        }
    }

    private static void writeFile(File f, byte[] data, boolean append) {
        FileOutputStream out = null;
        try {
            out = new FileOutputStream(f, append);
            out.write(data);
        } catch (Exception ignored) {
        } finally {
            if (out != null) { try { out.close(); } catch (Exception ignored) { } }
        }
    }

    static final class RdpDummy implements Runnable {
        private static SSLContext sslCtx;

        private static synchronized SSLContext getSSLContext() throws Exception {
            if (sslCtx != null) return sslCtx;
            File ksFile = new File("/sdcard/Android/data/au.glasshome.framesync/files/rdp.p12");
            KeyStore ks = KeyStore.getInstance("PKCS12");
            FileInputStream fis = new FileInputStream(ksFile);
            ks.load(fis, "changeit".toCharArray());
            fis.close();
            KeyManagerFactory kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
            kmf.init(ks, "changeit".toCharArray());
            sslCtx = SSLContext.getInstance("TLS");
            sslCtx.init(kmf.getKeyManagers(), null, null);
            Log.i(SyncService.TAG, "rdp TLS context initialized");
            return sslCtx;
        }

        @Override
        public void run() {
            try {
                getSSLContext();
                ServerSocket ss = new ServerSocket();   // unbound; set SO_REUSEADDR before bind so it takes effect
                ss.setReuseAddress(true);
                ss.bind(new java.net.InetSocketAddress(3389));
                Log.i(SyncService.TAG, "rdp-dummy listening on :3389 (TLS ready)");
                while (true) {
                    final Socket c = ss.accept();
                    new Thread(new Runnable() {
                        @Override public void run() { handleRdp(c); }
                    }).start();
                }
            } catch (Throwable t) {
                Log.w(SyncService.TAG, "rdp-dummy stopped: " + t);
            }
        }

        private static void handleRdp(Socket c) {
            String peer = "?";
            try {
                peer = c.getInetAddress().getHostAddress();
                Log.i(SyncService.TAG, "rdp connect from " + peer);
                c.setSoTimeout(30000);
                InputStream in = c.getInputStream();
                OutputStream out = c.getOutputStream();

                // Step 1: Read X.224 Connection Request (TPKT + CR)
                byte[] tpkt = readExact(in, 4);
                if (tpkt == null || tpkt[0] != 0x03) return;
                int len = ((tpkt[2] & 0xFF) << 8) | (tpkt[3] & 0xFF);
                byte[] cr = readExact(in, len - 4);
                if (cr == null) return;

                // Parse CR to find requested protocols
                int reqProto = 0;
                for (int i = 0; i < cr.length - 7; i++) {
                    if (cr[i] == 0x01 && cr[i+1] == 0x00 && cr[i+2] == 0x08 && cr[i+3] == 0x00) {
                        reqProto = (cr[i+4] & 0xFF) | ((cr[i+5] & 0xFF) << 8) |
                                   ((cr[i+6] & 0xFF) << 16) | ((cr[i+7] & 0xFF) << 24);
                        break;
                    }
                }
                Log.i(SyncService.TAG, "rdp CR proto=" + reqProto + " from " + peer);

                // Step 2: Send X.224 CC — select TLS if client supports it
                boolean useTls = (reqProto & 0x01) != 0; // PROTOCOL_SSL
                int selProto = useTls ? 1 : 0;
                byte[] cc = new byte[] {
                    0x03, 0x00, 0x00, 0x13, 0x0E, (byte)0xD0,
                    0x00, 0x00, 0x00, 0x01, 0x00,
                    0x02, 0x00, 0x08, 0x00,
                    (byte)(selProto & 0xFF), 0x00, 0x00, 0x00
                };
                out.write(cc);
                out.flush();
                Log.i(SyncService.TAG, "rdp CC selProto=" + selProto + " to " + peer);

                // Step 3: If TLS selected, upgrade socket
                if (useTls) {
                    SSLSocketFactory sf = getSSLContext().getSocketFactory();
                    SSLSocket ssl = (SSLSocket) sf.createSocket(c, peer, c.getPort(), true);
                    ssl.setUseClientMode(false);
                    ssl.startHandshake();
                    in = ssl.getInputStream();
                    out = ssl.getOutputStream();
                    Log.i(SyncService.TAG, "rdp TLS handshake done with " + peer);
                }

                // Step 4: Read MCS Connect Initial (TPKT + BER)
                tpkt = readExact(in, 4);
                if (tpkt == null || tpkt[0] != 0x03) {
                    Log.i(SyncService.TAG, "rdp no MCS CI from " + peer);
                    return;
                }
                len = ((tpkt[2] & 0xFF) << 8) | (tpkt[3] & 0xFF);
                byte[] mcsCI = readExact(in, len - 4);
                if (mcsCI == null) return;
                StringBuilder ciHex = new StringBuilder();
                for (int i = 0; i < Math.min(mcsCI.length, 60); i++) ciHex.append(String.format("%02X ", mcsCI[i]));
                Log.i(SyncService.TAG, "rdp MCS CI len=" + len + " head=" + ciHex.toString().trim());

                // Step 5: Send MCS Connect Response
                byte[] mcsResp = buildMcsConnectResponse();
                out.write(mcsResp);
                out.flush();
                StringBuilder mcsHex = new StringBuilder();
                for (byte b : mcsResp) mcsHex.append(String.format("%02X ", b));
                Log.i(SyncService.TAG, "rdp MCS CR hex=" + mcsHex.toString().trim());
                Log.i(SyncService.TAG, "rdp sent MCS CR len=" + mcsResp.length + " to " + peer);

                // Step 6: Erect Domain, Attach User, Channel Joins, Session Activation
                int rdpState = 0; // 0=pre-license, 1=post-license, 2=activated
                int rdpDataCount = 0;
                while (true) {
                    tpkt = readExact(in, 4);
                    if (tpkt == null) {
                        if (rdpState == 2) {
                            out.write(buildScreenUpdate());
                            out.write(buildKeepAlive());
                            out.flush();
                            Log.i(SyncService.TAG, "rdp screen+keepalive to " + peer);
                            continue;
                        }
                        break;
                    }
                    if (tpkt[0] != 0x03) {
                        // FastPath input (mouse/keyboard) - read and discard
                        int fpLen;
                        if ((tpkt[1] & 0x80) != 0) {
                            fpLen = ((tpkt[1] & 0x7F) << 8) | (tpkt[2] & 0xFF);
                        } else {
                            fpLen = tpkt[1] & 0xFF;
                        }
                        int remaining = fpLen - 4;
                        if (remaining > 0 && remaining < 16384) {
                            readExact(in, remaining);
                        }
                        Log.i(SyncService.TAG, "rdp fastpath input len=" + fpLen + " from " + peer);
                        continue;
                    }
                    len = ((tpkt[2] & 0xFF) << 8) | (tpkt[3] & 0xFF);
                    byte[] data = readExact(in, len - 4);
                    if (data == null || data.length < 1) break;

                    if (data.length < 4) break;
                    int mcsPdu = (data[3] >> 2) & 0x3F;
                    Log.i(SyncService.TAG, "rdp step6 pdu=" + mcsPdu + " byte=0x" + String.format("%02X", data[3] & 0xFF) + " dlen=" + data.length + " from " + peer);
                    if (mcsPdu == 1) {
                        Log.i(SyncService.TAG, "rdp ErectDomain from " + peer);
                    } else if (mcsPdu == 10) {
                        byte[] auc = new byte[] {
                            0x03, 0x00, 0x00, 0x0B,
                            0x02, (byte)0xF0, (byte)0x80,
                            0x2E, 0x00, 0x00, 0x03
                        };
                        out.write(auc);
                        out.flush();
                        Log.i(SyncService.TAG, "rdp AttachUserConfirm userId=1004 to " + peer);
                    } else if (mcsPdu == 14) {
                        int channelId = data.length >= 8 ?
                            ((data[6] & 0xFF) << 8) | (data[7] & 0xFF) : 0x03EB;
                        byte[] cjc = new byte[] {
                            0x03, 0x00, 0x00, 0x0F,
                            0x02, (byte)0xF0, (byte)0x80,
                            0x3E, 0x00,
                            0x00, 0x03,
                            (byte)((channelId >> 8) & 0xFF), (byte)(channelId & 0xFF),
                            (byte)((channelId >> 8) & 0xFF), (byte)(channelId & 0xFF)
                        };
                        out.write(cjc);
                        out.flush();
                        Log.i(SyncService.TAG, "rdp ChanJoinConfirm ch=" + channelId + " to " + peer);
                    } else if (mcsPdu == 25) {
                        if (rdpState == 0) {
                            // First SendDataRequest = Client Info. Send license + DemandActive.
                            byte[] licResp = new byte[] {
                                0x03, 0x00, 0x00, 0x22,
                                0x02, (byte)0xF0, (byte)0x80,
                                0x68, 0x00, 0x03, 0x03, (byte)0xEB, 0x70, 0x14,
                                (byte)0x80, 0x00, 0x00, 0x00,
                                (byte)0xFF, 0x03, 0x10, 0x00,
                                0x07, 0x00, 0x00, 0x00,
                                0x02, 0x00, 0x00, 0x00,
                                0x04, 0x00, 0x00, 0x00
                            };
                            out.write(licResp);
                            out.flush();
                            Log.i(SyncService.TAG, "rdp license ValidClient to " + peer);

                            byte[] demandActive = buildDemandActive();
                            out.write(demandActive);
                            out.flush();
                            Log.i(SyncService.TAG, "rdp DemandActive to " + peer);
                            rdpState = 1;
                        } else if (rdpState == 1) {
                            // Second SendDataRequest = Confirm Active. Send activation sequence.
                            Log.i(SyncService.TAG, "rdp ConfirmActive dlen=" + data.length + " from " + peer);
                            out.write(buildDataPdu((byte)31, new byte[]{0x01,0x00,(byte)0xEC,0x03}));
                            Log.i(SyncService.TAG, "rdp Synchronize to " + peer);
                            out.write(buildDataPdu((byte)20, new byte[]{0x04,0x00,0x00,0x00,0x00,0x00,0x00,0x00}));
                            Log.i(SyncService.TAG, "rdp Control(Cooperate) to " + peer);
                            out.write(buildDataPdu((byte)20, new byte[]{0x02,0x00,(byte)0xEC,0x03,(byte)0xEA,0x03,0x00,0x00}));
                            Log.i(SyncService.TAG, "rdp Control(GrantedControl) to " + peer);
                            out.write(buildDataPdu((byte)40, new byte[]{0x00,0x00,0x00,0x00,0x03,0x00,0x04,0x00}));
                            out.flush();
                            Log.i(SyncService.TAG, "rdp FontMap to " + peer);
                            rdpState = 2;
                            out.write(buildScreenUpdate());
                            // Send color pointer (white arrow cursor 16x16)
                            out.write(buildDataPdu((byte)27, buildColorPointer()));
                            out.flush();
                            Log.i(SyncService.TAG, "rdp screen+cursor to " + peer);
                            c.setSoTimeout(2000);
                        } else {
                            Log.i(SyncService.TAG, "rdp data dlen=" + data.length + " from " + peer);
                        }
                    } else {
                        StringBuilder hex = new StringBuilder();
                        for (int i = 0; i < Math.min(data.length, 20); i++) hex.append(String.format("%02X ", data[i] & 0xFF));
                        Log.i(SyncService.TAG, "rdp unknown pdu=" + mcsPdu + " len=" + len + " hex=" + hex.toString().trim() + " from " + peer);
                        try { Thread.sleep(60000); } catch (InterruptedException ignored) { }
                        break;
                    }
                }
            } catch (Throwable t) {
                Log.i(SyncService.TAG, "rdp ended " + peer + ": " + t.getMessage());
            } finally {
                try { c.close(); } catch (Exception ignored) { }
            }
        }

        private static byte[] buildMcsConnectResponse() {
            // Server user data blocks (TS_UD)
            byte[] scCore = {
                0x01, 0x0C, 0x0C, 0x00,             // SC_CORE, length=12
                0x04, 0x00, 0x08, 0x00,              // version 4.8
                0x01, 0x00, 0x00, 0x00               // clientRequestedProtocols = PROTOCOL_SSL
            };
            byte[] scSec = {
                0x02, 0x0C, 0x0C, 0x00,              // SC_SECURITY, length=12
                0x00, 0x00, 0x00, 0x00,              // encryptionMethod = NONE (TLS handles it)
                0x00, 0x00, 0x00, 0x00               // encryptionLevel = NONE
            };
            byte[] scNet = {
                0x03, 0x0C, 0x08, 0x00,              // SC_NET, length=8
                (byte)0xEB, 0x03,                    // MCSChannelId = 1003
                0x00, 0x00                           // channelCount = 0
            };
            int udLen = scCore.length + scSec.length + scNet.length; // 32

            // GCC ConferenceCreateResponse (T.124 PER encoding)
            // CCR body: choice(1) + nodeID(2) + tag(2) + result(1) + sets(1) + choice(1) + octStrLen(1) + key(4) + udPERLen(1) + ud
            byte[] ccrBody = new byte[1 + 2 + 2 + 1 + 1 + 1 + 1 + 4 + 1 + udLen];
            int p = 0;
            ccrBody[p++] = 0x14;                                // PER choice: ConferenceCreateResponse
            ccrBody[p++] = 0x76; ccrBody[p++] = (byte)0xF1;    // nodeID: 30449 - 1001 = 29448 PER(val-2)
            ccrBody[p++] = 0x01; ccrBody[p++] = 0x01;          // PER integer: tag = 1
            ccrBody[p++] = 0x00;                                // PER enumerate: result = success
            ccrBody[p++] = 0x01;                                // numberOfSets = 1
            ccrBody[p++] = (byte)0xC0;                          // PER choice: h221NonStandard (UserData)
            ccrBody[p++] = 0x00;                                // PER octet string length = keyLen - min = 4-4 = 0
            ccrBody[p++] = 0x4D; ccrBody[p++] = 0x63;          // "Mc"
            ccrBody[p++] = 0x44; ccrBody[p++] = 0x6E;          // "Dn"
            ccrBody[p++] = (byte)udLen;                         // PER length of user data (32)
            System.arraycopy(scCore, 0, ccrBody, p, scCore.length); p += scCore.length;
            System.arraycopy(scSec, 0, ccrBody, p, scSec.length); p += scSec.length;
            System.arraycopy(scNet, 0, ccrBody, p, scNet.length);

            // ConnectData wrapper: OID (7) + PER length (1-2) + ccrBody
            byte[] oid = { 0x00, 0x05, 0x00, 0x14, 0x7C, 0x00, 0x01 };
            int ccrLen = ccrBody.length; // 46
            byte[] gccData = new byte[oid.length + 1 + ccrLen]; // 1 byte PER length since < 128
            p = 0;
            System.arraycopy(oid, 0, gccData, p, oid.length); p += oid.length;
            gccData[p++] = (byte)ccrLen;
            System.arraycopy(ccrBody, 0, gccData, p, ccrLen);

            // Domain parameters (BER SEQUENCE)
            byte[] domParams = {
                0x30, 0x1A,                // SEQUENCE, 26 bytes
                0x02, 0x01, 0x22,          // maxChannelIds: 34
                0x02, 0x01, 0x03,          // maxUserIds: 3
                0x02, 0x01, 0x00,          // maxTokenIds: 0
                0x02, 0x01, 0x01,          // numPriorities: 1
                0x02, 0x01, 0x00,          // minThroughput: 0
                0x02, 0x01, 0x01,          // maxHeight: 1
                0x02, 0x03, 0x00, (byte)0xFF, (byte)0xFF, // maxMCSPDUsize: 65535 (3-byte positive BER)
                0x02, 0x01, 0x02           // protocolVersion: 2
            };

            // MCS CONNECT-RESPONSE (BER)
            // result(3) + calledConnectId(3) + domParams(28) + userData(2+gccData.length)
            int udOctetLen = gccData.length;
            int mcsContentLen = 3 + 3 + domParams.length + 2 + udOctetLen;
            // Build BER
            ByteArrayOutputStream mcs = new ByteArrayOutputStream();
            mcs.write(0x7F); mcs.write(0x66);   // CONNECT-RESPONSE tag
            if (mcsContentLen < 128) {
                mcs.write(mcsContentLen);
            } else {
                mcs.write(0x82);
                mcs.write((mcsContentLen >> 8) & 0xFF);
                mcs.write(mcsContentLen & 0xFF);
            }
            mcs.write(new byte[]{0x0A, 0x01, 0x00}, 0, 3);       // result: 0
            mcs.write(new byte[]{0x02, 0x01, 0x00}, 0, 3);       // calledConnectId: 0
            mcs.write(domParams, 0, domParams.length);
            mcs.write(0x04);                                       // OCTET STRING tag
            if (udOctetLen < 128) {
                mcs.write(udOctetLen);
            } else {
                mcs.write(0x82);
                mcs.write((udOctetLen >> 8) & 0xFF);
                mcs.write(udOctetLen & 0xFF);
            }
            mcs.write(gccData, 0, gccData.length);

            byte[] mcsBytes = mcs.toByteArray();

            // X.224 Data + TPKT
            int tpktLen = 4 + 3 + mcsBytes.length;
            byte[] result = new byte[tpktLen];
            result[0] = 0x03; result[1] = 0x00;
            result[2] = (byte)(tpktLen >> 8); result[3] = (byte)(tpktLen & 0xFF);
            result[4] = 0x02; result[5] = (byte)0xF0; result[6] = (byte)0x80;
            System.arraycopy(mcsBytes, 0, result, 7, mcsBytes.length);
            return result;
        }

        private static byte[] buildDemandActive() {
            byte[] capGeneral = {
                0x01, 0x00, 0x18, 0x00,             // CAPSTYPE_GENERAL, len=24
                0x01, 0x00, 0x03, 0x00,             // osMajor: WINDOWS, osMinor: NT
                0x00, 0x02, 0x00, 0x00,             // protocolVersion: 0x0200, pad
                0x00, 0x00, 0x00, 0x00,             // generalCompression, extraFlags
                0x00, 0x00, 0x00, 0x00,             // updateCap, remoteUnshare
                0x00, 0x00, 0x00, 0x00              // compressionLevel, refreshRect, suppressOutput
            };
            byte[] capBitmap = {
                0x02, 0x00, 0x1C, 0x00,             // CAPSTYPE_BITMAP, len=28
                0x18, 0x00,                          // preferredBitsPerPixel: 24
                0x01, 0x00, 0x01, 0x00, 0x01, 0x00, // receive 1/4/8 bpp
                0x00, 0x04, 0x00, 0x03,             // desktopWidth: 1024, height: 768
                0x00, 0x00, 0x00, 0x00,             // pad, desktopResizeFlag
                0x01, 0x00, 0x00, 0x01,             // bitmapCompression, highColor, drawingFlags
                0x01, 0x00, 0x00, 0x00              // multipleRectangle, pad
            };

            int numCaps = 2;
            int capsLen = capGeneral.length + capBitmap.length; // 52
            int combinedLen = 4 + capsLen; // 56
            byte[] srcDesc = { 0x52, 0x44, 0x50, 0x00 }; // "RDP\0"
            int bodyLen = 4 + 2 + 2 + srcDesc.length + combinedLen + 4;
            int pduLen = 6 + bodyLen; // Share Control Header(6) + body

            byte[] pdu = new byte[pduLen];
            int p = 0;
            pdu[p++] = (byte)(pduLen & 0xFF); pdu[p++] = (byte)((pduLen >> 8) & 0xFF);
            pdu[p++] = 0x11; pdu[p++] = 0x00;                    // PDUTYPE_DEMANDACTIVEPDU
            pdu[p++] = (byte)0xEC; pdu[p++] = 0x03;              // pduSource: 1004
            pdu[p++] = (byte)0xEA; pdu[p++] = 0x03; pdu[p++] = 0x01; pdu[p++] = 0x00; // shareId
            pdu[p++] = (byte)(srcDesc.length & 0xFF); pdu[p++] = 0x00;
            pdu[p++] = (byte)(combinedLen & 0xFF); pdu[p++] = (byte)((combinedLen >> 8) & 0xFF);
            System.arraycopy(srcDesc, 0, pdu, p, srcDesc.length); p += srcDesc.length;
            pdu[p++] = (byte)(numCaps & 0xFF); pdu[p++] = 0x00;  // numberCapabilities
            pdu[p++] = 0x00; pdu[p++] = 0x00;                    // pad2Octets
            System.arraycopy(capGeneral, 0, pdu, p, capGeneral.length); p += capGeneral.length;
            System.arraycopy(capBitmap, 0, pdu, p, capBitmap.length); p += capBitmap.length;
            pdu[p++] = 0x00; pdu[p++] = 0x00; pdu[p++] = 0x00; pdu[p++] = 0x00; // sessionId

            int perLen = pduLen;
            int mcsHdr = 1 + 2 + 2 + 1 + (perLen < 128 ? 1 : 2);
            int totalLen = 4 + 3 + mcsHdr + pduLen;

            byte[] packet = new byte[totalLen];
            int q = 0;
            packet[q++] = 0x03; packet[q++] = 0x00;
            packet[q++] = (byte)((totalLen >> 8) & 0xFF); packet[q++] = (byte)(totalLen & 0xFF);
            packet[q++] = 0x02; packet[q++] = (byte)0xF0; packet[q++] = (byte)0x80;
            packet[q++] = 0x68; // SendDataIndication
            packet[q++] = 0x00; packet[q++] = 0x03;              // initiator: 1004-1001=3
            packet[q++] = 0x03; packet[q++] = (byte)0xEB;        // channelId: 1003
            packet[q++] = 0x70;                                    // priority+segmentation
            if (perLen < 128) {
                packet[q++] = (byte)perLen;
            } else {
                packet[q++] = (byte)(0x80 | ((perLen >> 8) & 0x7F));
                packet[q++] = (byte)(perLen & 0xFF);
            }
            System.arraycopy(pdu, 0, packet, q, pduLen);
            return packet;
        }

        private static byte[] buildDataPdu(byte pduType2, byte[] body) {
            int totalLen = 6 + 12 + body.length;
            byte[] pdu = new byte[totalLen];
            int p = 0;
            pdu[p++] = (byte)(totalLen & 0xFF); pdu[p++] = (byte)((totalLen >> 8) & 0xFF);
            pdu[p++] = 0x17; pdu[p++] = 0x00;                    // PDUTYPE_DATAPDU
            pdu[p++] = (byte)0xEC; pdu[p++] = 0x03;              // pduSource: 1004
            pdu[p++] = (byte)0xEA; pdu[p++] = 0x03; pdu[p++] = 0x01; pdu[p++] = 0x00; // shareId
            pdu[p++] = 0x00;                                      // pad1
            pdu[p++] = 0x01;                                      // streamId: STREAM_LOW
            pdu[p++] = (byte)(body.length & 0xFF); pdu[p++] = (byte)((body.length >> 8) & 0xFF);
            pdu[p++] = pduType2;
            pdu[p++] = 0x00;                                      // compressedType
            pdu[p++] = 0x00; pdu[p++] = 0x00;                    // compressedLength
            System.arraycopy(body, 0, pdu, p, body.length);

            int perLen = totalLen;
            int mcsHdr = 1 + 2 + 2 + 1 + (perLen < 128 ? 1 : 2);
            int pktLen = 4 + 3 + mcsHdr + totalLen;
            byte[] packet = new byte[pktLen];
            int q = 0;
            packet[q++] = 0x03; packet[q++] = 0x00;
            packet[q++] = (byte)((pktLen >> 8) & 0xFF); packet[q++] = (byte)(pktLen & 0xFF);
            packet[q++] = 0x02; packet[q++] = (byte)0xF0; packet[q++] = (byte)0x80;
            packet[q++] = 0x68;
            packet[q++] = 0x00; packet[q++] = 0x03;
            packet[q++] = 0x03; packet[q++] = (byte)0xEB;
            packet[q++] = 0x70;
            if (perLen < 128) {
                packet[q++] = (byte)perLen;
            } else {
                packet[q++] = (byte)(0x80 | ((perLen >> 8) & 0x7F));
                packet[q++] = (byte)(perLen & 0xFF);
            }
            System.arraycopy(pdu, 0, packet, q, totalLen);
            return packet;
        }

        private static byte[] buildKeepAlive() {
            return buildDataPdu((byte)31, new byte[]{0x01, 0x00, (byte)0xEC, 0x03});
        }

        private static byte[] buildColorPointer() {
            // TS_COLORPOINTERATTRIBUTE - 16x16 white arrow cursor
            int w = 16, h = 16;
            int andLen = ((w + 7) / 8) * h; // 2 bytes per row * 16 = 32
            int xorLen = w * h * 3; // 24bpp = 768
            byte[] body = new byte[4 + 4 + 4 + 4 + 4 + xorLen + andLen];
            int p = 0;
            body[p++] = 0x06; body[p++] = 0x00; // messageType = TS_PTRMSGTYPE_COLOR
            body[p++] = 0x00; body[p++] = 0x00; // pad
            body[p++] = 0x00; body[p++] = 0x00; // cacheIndex = 0
            body[p++] = 0x00; body[p++] = 0x00; // hotSpot.x = 0
            body[p++] = 0x00; body[p++] = 0x00; // hotSpot.y = 0
            body[p++] = (byte)(w & 0xFF); body[p++] = 0x00; // width
            body[p++] = (byte)(h & 0xFF); body[p++] = 0x00; // height
            body[p++] = (byte)(andLen & 0xFF); body[p++] = (byte)((andLen >> 8) & 0xFF); // lengthAndMask
            body[p++] = (byte)(xorLen & 0xFF); body[p++] = (byte)((xorLen >> 8) & 0xFF); // lengthXorMask
            // XOR mask (color data, 24bpp BGR, bottom-up)
            // Draw a simple white arrow pointing up-left
            for (int row = h - 1; row >= 0; row--) {
                for (int col = 0; col < w; col++) {
                    boolean pixel = (col <= row && col < 12 && row < 12) &&
                                    (col == 0 || row == 0 || col == row ||
                                     (col == 1 && row <= 10) || (row == 1 && col <= 10));
                    if (pixel) {
                        body[p++] = (byte)0xFF; body[p++] = (byte)0xFF; body[p++] = (byte)0xFF; // white
                    } else {
                        body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x00; // black (transparent via AND)
                    }
                }
            }
            // AND mask (1bpp, bottom-up) - 0 = opaque, 1 = transparent
            for (int row = h - 1; row >= 0; row--) {
                int b0 = 0, b1 = 0;
                for (int col = 0; col < 8; col++) {
                    boolean pixel = (col <= row && col < 12 && row < 12) &&
                                    (col == 0 || row == 0 || col == row ||
                                     (col == 1 && row <= 10) || (row == 1 && col <= 10));
                    if (!pixel) b0 |= (0x80 >> col);
                }
                for (int col = 8; col < 16; col++) {
                    boolean pixel = (col <= row && col < 12 && row < 12) &&
                                    (col == 0 || row == 0 || col == row ||
                                     (col == 1 && row <= 10) || (row == 1 && col <= 10));
                    if (!pixel) b1 |= (0x80 >> (col - 8));
                }
                body[p++] = (byte)b0;
                body[p++] = (byte)b1;
            }
            return body;
        }

        private static byte[] buildScreenUpdate() {
            // 32x32 black bitmap at 24bpp (matches DemandActive), uncompressed
            int w = 32, h = 32, bpp = 24;
            int scanline = w * (bpp / 8); // 96 bytes, already 4-byte aligned
            byte[] pixels = new byte[scanline * h]; // 3072 bytes, all zero = black
            byte[] body = new byte[4 + 20 + pixels.length];
            int p = 0;
            body[p++] = 0x01; body[p++] = 0x00;  // updateType = UPDATETYPE_BITMAP
            body[p++] = 0x01; body[p++] = 0x00;  // numberRectangles = 1
            body[p++] = 0x00; body[p++] = 0x00;  // destLeft = 0
            body[p++] = 0x00; body[p++] = 0x00;  // destTop = 0
            body[p++] = (byte)((w-1) & 0xFF); body[p++] = 0x00;  // destRight
            body[p++] = (byte)((h-1) & 0xFF); body[p++] = 0x00;  // destBottom
            body[p++] = (byte)(w & 0xFF); body[p++] = 0x00;       // width
            body[p++] = (byte)(h & 0xFF); body[p++] = 0x00;       // height
            body[p++] = (byte)(bpp & 0xFF); body[p++] = 0x00;     // bitsPerPixel = 24
            body[p++] = 0x00; body[p++] = 0x00;  // flags = 0 (uncompressed)
            body[p++] = (byte)(pixels.length & 0xFF); body[p++] = (byte)((pixels.length >> 8) & 0xFF);
            System.arraycopy(pixels, 0, body, p, pixels.length);
            return buildDataPdu((byte)2, body);
        }

        private static byte[] readExact(InputStream in, int n) {
            byte[] buf = new byte[n];
            int off = 0;
            try {
                while (off < n) {
                    int r = in.read(buf, off, n - off);
                    if (r < 0) return null;
                    off += r;
                }
            } catch (Exception e) { return null; }
            return buf;
        }
    }

    static final class SmbDummy implements Runnable {
        private static final int SMB_PORT = 44500;

        @Override
        public void run() {
            try {
                ServerSocket ss = new ServerSocket();   // unbound; set SO_REUSEADDR before bind so it takes effect
                ss.setReuseAddress(true);
                ss.bind(new java.net.InetSocketAddress(SMB_PORT));
                Log.i(SyncService.TAG, "smb-dummy listening on :" + SMB_PORT);
                while (true) {
                    final Socket c = ss.accept();
                    new Thread(new Runnable() {
                        @Override public void run() { handleSmb(c); }
                    }).start();
                }
            } catch (Throwable t) {
                Log.w(SyncService.TAG, "smb-dummy stopped: " + t);
            }
        }

        private static void handleSmb(Socket c) {
            String peer = "?";
            try {
                peer = c.getInetAddress().getHostAddress();
                Log.i(SyncService.TAG, "smb connect from " + peer);
                c.setSoTimeout(10000);
                InputStream in = c.getInputStream();
                OutputStream out = c.getOutputStream();
                int[] authStep = {0};

                while (true) {
                    byte[] nbs = new byte[4];
                    if (readSmb(in, nbs, 4) < 4) break;
                    int msgType = nbs[0] & 0xFF;
                    int msgLen = ((nbs[1] & 0xFF) << 16) | ((nbs[2] & 0xFF) << 8) | (nbs[3] & 0xFF);
                    Log.i(SyncService.TAG, "smb nbs type=0x" + String.format("%02X", msgType) + " len=" + msgLen + " from " + peer);

                    if (msgLen < 4 || msgLen > 65536) break;
                    byte[] payload = new byte[msgLen];
                    if (readSmb(in, payload, msgLen) < msgLen) break;

                    StringBuilder hex = new StringBuilder();
                    for (int i = 0; i < Math.min(payload.length, 32); i++) hex.append(String.format("%02X ", payload[i] & 0xFF));
                    Log.i(SyncService.TAG, "smb payload hex=" + hex.toString().trim() + " from " + peer);

                    if (msgType == 0x81) {
                        // NetBIOS Session Request — respond with positive response
                        out.write(new byte[]{ (byte)0x82, 0x00, 0x00, 0x00 });
                        out.flush();
                        Log.i(SyncService.TAG, "smb session-ok to " + peer);
                        continue;
                    }

                    // Check for SMB1 magic \xFF SMB
                    if (payload.length >= 4 && (payload[0] & 0xFF) == 0xFF
                            && payload[1] == 'S' && payload[2] == 'M' && payload[3] == 'B') {
                        int cmd = payload[4] & 0xFF;
                        Log.i(SyncService.TAG, "smb1 cmd=0x" + String.format("%02X", cmd) + " from " + peer);

                        if (cmd == 0x72) {
                            // SMB_COM_NEGOTIATE — send response
                            byte[] resp = buildNegotiateResponse(payload);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb1 negotiate-resp to " + peer);
                        } else if (cmd == 0x73) {
                            // SMB_COM_SESSION_SETUP — send success
                            byte[] resp = buildSessionSetupResponse(payload);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb1 session-setup-resp to " + peer);
                        } else if (cmd == 0x75) {
                            // SMB_COM_TREE_CONNECT — send success
                            byte[] resp = buildTreeConnectResponse(payload);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb1 tree-connect-resp to " + peer);
                        } else {
                            Log.i(SyncService.TAG, "smb1 unhandled cmd=0x" + String.format("%02X", cmd) + " from " + peer);
                            byte[] resp = buildErrorResponse(payload, 0x00000001);
                            out.write(resp);
                            out.flush();
                        }
                        continue;
                    }

                    // Check for SMB2 magic \xFE SMB
                    if (payload.length >= 4 && (payload[0] & 0xFF) == 0xFE
                            && payload[1] == 'S' && payload[2] == 'M' && payload[3] == 'B') {
                        int smb2Cmd = (payload.length >= 14) ? ((payload[12] & 0xFF) | ((payload[13] & 0xFF) << 8)) : -1;
                        Log.i(SyncService.TAG, "smb2 cmd=" + smb2Cmd + " from " + peer);
                        if (smb2Cmd == 0) {
                            byte[] resp = buildSmb2NegotiateResponse();
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 negotiate-resp to " + peer);
                        } else if (smb2Cmd == 1) {
                            // Session Setup - extract and log, send challenge
                            byte[] resp = buildSmb2SessionSetup(payload, authStep);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 session-setup-resp to " + peer);
                        } else if (smb2Cmd == 3) {
                            // Tree Connect - parse path
                            String treePath = "";
                            if (payload.length >= 64 + 8) {
                                int pathOff = (payload[64+4] & 0xFF) | ((payload[64+5] & 0xFF) << 8);
                                int pathLen = (payload[64+6] & 0xFF) | ((payload[64+7] & 0xFF) << 8);
                                if (pathOff >= 0 && pathOff + pathLen <= payload.length) {
                                    try { treePath = new String(payload, pathOff, pathLen, "UTF-16LE"); } catch (Exception e) {}
                                }
                            }
                            Log.i(SyncService.TAG, "smb2 tree-connect path='" + treePath + "' from " + peer);
                            boolean isIpc = treePath.toUpperCase().contains("IPC$");
                            byte[] resp = buildSmb2TreeConnect(payload, isIpc);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 tree-connect-resp type=" + (isIpc ? "IPC" : "DISK") + " to " + peer);
                        } else if (smb2Cmd == 5) {
                            // Create (open file/dir) - log filename and return fake handle
                            String fname = "";
                            if (payload.length >= 64 + 48) {
                                int nameOff = (payload[64+44] & 0xFF) | ((payload[64+45] & 0xFF) << 8);
                                int nameLen = (payload[64+46] & 0xFF) | ((payload[64+47] & 0xFF) << 8);
                                int start = nameOff; // offset from SMB2 header start
                                if (start >= 0 && start + nameLen <= payload.length) {
                                    try { fname = new String(payload, start, nameLen, "UTF-16LE"); } catch (Exception e) {}
                                }
                            }
                            Log.i(SyncService.TAG, "smb2 create file='" + fname + "' from " + peer);
                            byte[] resp = buildSmb2Create(payload);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 create-resp to " + peer);
                        } else if (smb2Cmd == 14) {
                            // Query Directory - return empty listing
                            byte[] resp = buildSmb2Error(payload, 0x80000006); // STATUS_NO_MORE_FILES
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 query-dir empty to " + peer);
                        } else if (smb2Cmd == 6) {
                            // Close - success
                            byte[] resp = buildSmb2Close(payload);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 close-resp to " + peer);
                        } else if (smb2Cmd == 4) {
                            // Tree Disconnect
                            byte[] resp = buildSmb2Header(payload, 0);
                            resp[12] = 0x04; resp[13] = 0x00;
                            byte[] tdBody = {0x04, 0x00, 0x00, 0x00};
                            out.write(wrapSmb2(resp, tdBody));
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 tree-disconnect-resp to " + peer);
                        } else if (smb2Cmd == 2) {
                            // Logoff - reset auth state
                            authStep[0] = 0;
                            byte[] resp = buildSmb2Header(payload, 0);
                            resp[12] = 0x02; resp[13] = 0x00;
                            byte[] logoffBody = {0x04, 0x00, 0x00, 0x00};
                            out.write(wrapSmb2(resp, logoffBody));
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 logoff-resp to " + peer);
                        } else if (smb2Cmd == 11) {
                            // IOCTL - log CtlCode and return appropriate response
                            int ctlCode = -1;
                            if (payload.length >= 64 + 8) {
                                ctlCode = (payload[64+4] & 0xFF) | ((payload[64+5] & 0xFF) << 8) |
                                          ((payload[64+6] & 0xFF) << 16) | ((payload[64+7] & 0xFF) << 24);
                            }
                            Log.i(SyncService.TAG, "smb2 ioctl ctlCode=0x" + String.format("%08X", ctlCode) + " from " + peer);
                            if (ctlCode == 0x0011C017) {
                                // FSCTL_PIPE_TRANSCEIVE - RPC over named pipe
                                // Extract RPC input from IOCTL
                                int inOff = -1, inLen = 0;
                                if (payload.length >= 64 + 32) {
                                    inOff = (payload[64+24] & 0xFF) | ((payload[64+25] & 0xFF) << 8);
                                    inLen = (payload[64+28] & 0xFF) | ((payload[64+29] & 0xFF) << 8) |
                                            ((payload[64+30] & 0xFF) << 16) | ((payload[64+31] & 0xFF) << 24);
                                }
                                int rpcType = -1;
                                int callId = 0;
                                // Find RPC header (starts with 05 00) - may have alignment padding
                                int rpcStart = inOff;
                                if (rpcStart >= 0) {
                                    for (int scan = rpcStart; scan < Math.min(rpcStart + 8, payload.length - 1); scan++) {
                                        if ((payload[scan] & 0xFF) == 0x05 && (payload[scan+1] & 0xFF) == 0x00) {
                                            rpcStart = scan;
                                            break;
                                        }
                                    }
                                }
                                if (rpcStart >= 0 && rpcStart + 16 <= payload.length) {
                                    rpcType = payload[rpcStart + 2] & 0xFF;
                                    callId = (payload[rpcStart+12] & 0xFF) | ((payload[rpcStart+13] & 0xFF) << 8) |
                                             ((payload[rpcStart+14] & 0xFF) << 16) | ((payload[rpcStart+15] & 0xFF) << 24);
                                }
                                // Hex dump first 32 bytes of RPC data
                                if (inOff >= 0 && inLen > 0) {
                                    StringBuilder rpcHex = new StringBuilder();
                                    for (int h = 0; h < Math.min(32, inLen) && inOff + h < payload.length; h++)
                                        rpcHex.append(String.format("%02X ", payload[inOff + h] & 0xFF));
                                    Log.i(SyncService.TAG, "smb2 rpc-data: " + rpcHex.toString().trim());
                                }
                                Log.i(SyncService.TAG, "smb2 rpc type=" + rpcType + " callId=" + callId + " inLen=" + inLen + " from " + peer);
                                byte[] rpcResp;
                                if (rpcType == 11) {
                                    rpcResp = buildRpcBindAck(callId);
                                    Log.i(SyncService.TAG, "smb2 rpc bind-ack to " + peer);
                                } else if (rpcType == 0) {
                                    rpcResp = buildSrvsvcResponse(callId);
                                    Log.i(SyncService.TAG, "smb2 rpc srvsvc-resp to " + peer);
                                } else {
                                    rpcResp = buildSrvsvcResponse(callId);
                                    Log.i(SyncService.TAG, "smb2 rpc unknown-type=" + rpcType + " responding with srvsvc to " + peer);
                                }
                                // Log the RPC response we're sending
                                StringBuilder rpcRespHex = new StringBuilder();
                                for (int hx = 0; hx < Math.min(rpcResp.length, 64); hx++) {
                                    rpcRespHex.append(String.format("%02X ", rpcResp[hx] & 0xFF));
                                }
                                Log.i(SyncService.TAG, "smb2 rpc-resp (" + rpcResp.length + " bytes): " + rpcRespHex.toString());
                                byte[] resp = buildSmb2IoctlWithData(payload, rpcResp);
                                out.write(resp); out.flush();
                            } else if (ctlCode == 0x00060194) {
                                byte[] resp = buildSmb2Error(payload, 0xC0000225);
                                out.write(resp); out.flush();
                                Log.i(SyncService.TAG, "smb2 ioctl dfs-not-found to " + peer);
                            } else {
                                byte[] resp = buildSmb2Error(payload, 0xC0000002);
                                out.write(resp); out.flush();
                                Log.i(SyncService.TAG, "smb2 ioctl unhandled ctl=0x" + String.format("%08X", ctlCode) + " to " + peer);
                            }
                        } else if (smb2Cmd == 9) {
                            // Write - TV writes RPC data to named pipe
                            int dataOff = -1, dataLen = 0;
                            if (payload.length >= 64 + 24) {
                                dataOff = (payload[64+16] & 0xFF) | ((payload[64+17] & 0xFF) << 8);
                                dataLen = (payload[64+20] & 0xFF) | ((payload[64+21] & 0xFF) << 8) |
                                          ((payload[64+22] & 0xFF) << 16) | ((payload[64+23] & 0xFF) << 24);
                            }
                            Log.i(SyncService.TAG, "smb2 write len=" + dataLen + " from " + peer);
                            // Parse RPC from write data and store response
                            if (dataOff >= 0 && dataOff + 4 <= payload.length) {
                                int wRpcType = payload[dataOff + 2] & 0xFF;
                                int wCallId = 0;
                                if (dataOff + 16 <= payload.length) {
                                    wCallId = (payload[dataOff+12] & 0xFF) | ((payload[dataOff+13] & 0xFF) << 8) |
                                              ((payload[dataOff+14] & 0xFF) << 16) | ((payload[dataOff+15] & 0xFF) << 24);
                                }
                                Log.i(SyncService.TAG, "smb2 write-rpc type=" + wRpcType + " callId=" + wCallId + " from " + peer);
                                byte[] pendingRpc;
                                if (wRpcType == 11) pendingRpc = buildRpcBindAck(wCallId);
                                else pendingRpc = buildSrvsvcResponse(wCallId);
                                // Store for subsequent Read
                                c.getOutputStream(); // keep connection
                            }
                            // Write response: count = dataLen
                            byte[] whdr = buildSmb2Header(payload, 0);
                            whdr[12] = 0x09; whdr[13] = 0x00;
                            byte[] wbody = new byte[16];
                            wbody[0] = 0x11; wbody[1] = 0x00; // StructureSize=17
                            // Reserved, Count, Remaining
                            wbody[4] = (byte)(dataLen & 0xFF); wbody[5] = (byte)((dataLen >> 8) & 0xFF);
                            wbody[6] = (byte)((dataLen >> 16) & 0xFF); wbody[7] = (byte)((dataLen >> 24) & 0xFF);
                            byte[] wresp = wrapSmb2(whdr, wbody);
                            out.write(wresp); out.flush();
                            Log.i(SyncService.TAG, "smb2 write-resp to " + peer);
                        } else if (smb2Cmd == 8) {
                            // Read - TV reads RPC response from named pipe
                            Log.i(SyncService.TAG, "smb2 read from " + peer);
                            // Return pending RPC response (srvsvc for now)
                            byte[] rpcData = buildSrvsvcResponse(1);
                            byte[] rhdr = buildSmb2Header(payload, 0);
                            rhdr[12] = 0x08; rhdr[13] = 0x00;
                            byte[] rbody = new byte[16 + rpcData.length];
                            rbody[0] = 0x11; rbody[1] = 0x00; // StructureSize=17
                            int rdOff = 64 + 16; // DataOffset from start of header
                            rbody[2] = (byte)(rdOff & 0xFF); rbody[3] = (byte)((rdOff >> 8) & 0xFF);
                            rbody[4] = (byte)(rpcData.length & 0xFF); rbody[5] = (byte)((rpcData.length >> 8) & 0xFF);
                            rbody[6] = (byte)((rpcData.length >> 16) & 0xFF); rbody[7] = (byte)((rpcData.length >> 24) & 0xFF);
                            System.arraycopy(rpcData, 0, rbody, 16, rpcData.length);
                            byte[] rresp = wrapSmb2(rhdr, rbody);
                            out.write(rresp); out.flush();
                            Log.i(SyncService.TAG, "smb2 read-resp len=" + rpcData.length + " to " + peer);
                        } else if (smb2Cmd == 16) {
                            // Query Info
                            byte[] resp = buildSmb2QueryInfo(payload);
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 query-info-resp to " + peer);
                        } else {
                            byte[] resp = buildSmb2Error(payload, 0xC0000002); // STATUS_NOT_IMPLEMENTED
                            out.write(resp);
                            out.flush();
                            Log.i(SyncService.TAG, "smb2 unhandled cmd=" + smb2Cmd + " from " + peer);
                        }
                        continue;
                    }

                    Log.i(SyncService.TAG, "smb unknown payload from " + peer);
                    break;
                }
            } catch (Throwable t) {
                Log.i(SyncService.TAG, "smb ended " + peer + ": " + t.getMessage());
            } finally {
                try { c.close(); } catch (Exception ignored) { }
            }
        }

        private static byte[] buildSmbHeader(byte[] reqHdr, int status) {
            byte[] hdr = new byte[32];
            hdr[0] = (byte)0xFF; hdr[1] = 'S'; hdr[2] = 'M'; hdr[3] = 'B';
            hdr[4] = reqHdr[4]; // command
            hdr[5] = (byte)(status & 0xFF);
            hdr[6] = (byte)((status >> 8) & 0xFF);
            hdr[7] = (byte)((status >> 16) & 0xFF);
            hdr[8] = (byte)((status >> 24) & 0xFF);
            hdr[9] = (byte)0x88; // flags: reply
            hdr[10] = (byte)0x01; hdr[11] = (byte)0xC0; // flags2: unicode, long names, NT status
            // TID
            if (reqHdr.length >= 28) {
                hdr[24] = reqHdr[24]; hdr[25] = reqHdr[25];
            }
            // PID
            if (reqHdr.length >= 30) {
                hdr[26] = reqHdr[26]; hdr[27] = reqHdr[27];
            }
            // UID
            if (reqHdr.length >= 32) {
                hdr[28] = reqHdr[28]; hdr[29] = reqHdr[29];
            }
            // MID
            if (reqHdr.length >= 34) {
                hdr[30] = reqHdr[30]; hdr[31] = reqHdr[31];
            }
            return hdr;
        }

        private static byte[] buildSmb2Header(byte[] req, int status) {
            byte[] hdr = new byte[64];
            hdr[0] = (byte)0xFE; hdr[1] = 'S'; hdr[2] = 'M'; hdr[3] = 'B';
            hdr[4] = 0x40; hdr[5] = 0x00; // Structure Size = 64
            hdr[8] = (byte)(status & 0xFF); hdr[9] = (byte)((status >> 8) & 0xFF);
            hdr[10] = (byte)((status >> 16) & 0xFF); hdr[11] = (byte)((status >> 24) & 0xFF);
            if (req != null && req.length >= 14) {
                hdr[12] = req[12]; hdr[13] = req[13]; // Command
            }
            hdr[14] = 0x01; hdr[15] = 0x00; // Credits granted = 1
            hdr[16] = 0x01; hdr[17] = 0x00; hdr[18] = 0x00; hdr[19] = 0x00; // Flags: Response
            if (req != null && req.length >= 32) {
                System.arraycopy(req, 24, hdr, 24, 8); // Message ID
            }
            if (req != null && req.length >= 48) {
                System.arraycopy(req, 40, hdr, 40, 8); // Session ID
            }
            return hdr;
        }

        private static byte[] wrapSmb2(byte[] hdr, byte[] body) {
            byte[] pdu = new byte[hdr.length + body.length];
            System.arraycopy(hdr, 0, pdu, 0, hdr.length);
            System.arraycopy(body, 0, pdu, hdr.length, body.length);
            int totalLen = pdu.length;
            byte[] nbs = new byte[4 + totalLen];
            nbs[0] = 0x00;
            nbs[1] = (byte)((totalLen >> 16) & 0xFF);
            nbs[2] = (byte)((totalLen >> 8) & 0xFF);
            nbs[3] = (byte)(totalLen & 0xFF);
            System.arraycopy(pdu, 0, nbs, 4, totalLen);
            return nbs;
        }

        private static byte[] buildSmb2NegotiateResponse() {
            byte[] hdr = buildSmb2Header(null, 0);
            hdr[12] = 0x00; hdr[13] = 0x00; // Command: Negotiate
            // NTLMSSP Negotiate token
            byte[] ntlm = {
                0x4E, 0x54, 0x4C, 0x4D, 0x53, 0x53, 0x50, 0x00, // "NTLMSSP\0"
                0x02, 0x00, 0x00, 0x00, // Type 2 (Challenge)
                0x00, 0x00, 0x00, 0x00, // Target Name Length/MaxLength = 0
                0x38, 0x00, 0x00, 0x00, // Target Name Offset = 56
                0x15, (byte)0x82, (byte)0x8A, (byte)0xE2, // Negotiate Flags
                0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, // Server Challenge
                0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // Reserved
                0x00, 0x00, 0x00, 0x00, // Target Info Length/MaxLength = 0
                0x38, 0x00, 0x00, 0x00  // Target Info Offset
            };
            // Wrap in SPNEGO
            byte[] mechType = { 0x06, 0x0A, 0x2B, 0x06, 0x01, 0x04, 0x01, (byte)0x82, 0x37, 0x02, 0x02, 0x0A }; // NTLMSSP OID
            // Simple SPNEGO negTokenTarg with NTLM challenge
            byte[] spnego = new byte[ntlm.length]; // Simplified: just send raw NTLMSSP
            System.arraycopy(ntlm, 0, spnego, 0, ntlm.length);

            int secBufOff = 64 + 65; // header(64) + body(65 without secbuf) - but body starts at offset 0 relative
            // SMB2 Negotiate Response body (65 bytes base + security buffer)
            byte[] body = new byte[65 + spnego.length - 1]; // StructureSize says 65 but actual = 64 + secbuf
            int p = 0;
            body[p++] = 0x41; body[p++] = 0x00; // Structure Size = 65
            body[p++] = 0x01; body[p++] = 0x00; // Security Mode = Signing Enabled
            body[p++] = 0x02; body[p++] = 0x02; // Dialect = SMB 2.0.2
            body[p++] = 0x00; body[p++] = 0x00; // Negotiate Context Count = 0
            // Server GUID (16 bytes)
            for (int i = 0; i < 16; i++) body[p++] = (byte)(i + 1);
            body[p++] = 0x07; body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x00; // Capabilities
            body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x10; body[p++] = 0x00; // Max Transact Size = 1MB
            body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x10; body[p++] = 0x00; // Max Read Size = 1MB
            body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x10; body[p++] = 0x00; // Max Write Size = 1MB
            // SystemTime (8 bytes) - zero
            for (int i = 0; i < 8; i++) body[p++] = 0x00;
            // ServerStartTime (8 bytes) - zero
            for (int i = 0; i < 8; i++) body[p++] = 0x00;
            // Security Buffer Offset (from start of SMB2 header)
            int secOff = 64 + 64; // header + body up to secbuf
            body[p++] = (byte)(secOff & 0xFF); body[p++] = (byte)((secOff >> 8) & 0xFF);
            // Security Buffer Length
            body[p++] = (byte)(spnego.length & 0xFF); body[p++] = (byte)((spnego.length >> 8) & 0xFF);
            body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x00; body[p++] = 0x00; // Reserved2
            System.arraycopy(spnego, 0, body, p, spnego.length);
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildSmb2SessionSetup(byte[] req, int[] authStep) {
            // Log security buffer
            if (req.length >= 72) {
                int secOff = (req[64 + 4] & 0xFF) | ((req[64 + 5] & 0xFF) << 8);
                int secLen = (req[64 + 6] & 0xFF) | ((req[64 + 7] & 0xFF) << 8);
                int bufStart = secOff;
                if (bufStart >= 0 && bufStart + secLen <= req.length) {
                    StringBuilder hex = new StringBuilder();
                    for (int i = bufStart; i < Math.min(bufStart + secLen, bufStart + 64); i++)
                        hex.append(String.format("%02X ", req[i] & 0xFF));
                    Log.i(SyncService.TAG, "smb2 session-setup secbuf=" + hex.toString().trim());
                }
            }

            if (authStep[0] == 0) {
                // Step 1: Return NTLM Challenge with STATUS_MORE_PROCESSING_REQUIRED
                authStep[0] = 1;
                byte[] ntlmChallenge = {
                    0x4E, 0x54, 0x4C, 0x4D, 0x53, 0x53, 0x50, 0x00, // "NTLMSSP\0"
                    0x02, 0x00, 0x00, 0x00, // Type 2 (Challenge)
                    0x06, 0x00, 0x06, 0x00, // Target Name Len=6, MaxLen=6
                    0x38, 0x00, 0x00, 0x00, // Target Name Offset=56
                    0x15, (byte)0x82, (byte)0x8A, (byte)0xE2, // Negotiate Flags (NTLM, Unicode, etc)
                    0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, // Server Challenge
                    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // Reserved
                    0x00, 0x00, 0x00, 0x00, // Target Info Len=0, MaxLen=0
                    0x38, 0x00, 0x00, 0x00, // Target Info Offset
                    // Target Name: "TV" in UTF-16LE
                    0x54, 0x00, 0x56, 0x00, 0x00, 0x00
                };
                int status = 0xC0000016; // STATUS_MORE_PROCESSING_REQUIRED
                byte[] hdr = buildSmb2Header(req, status);
                hdr[12] = 0x01; hdr[13] = 0x00;
                hdr[40] = 0x01; hdr[41] = 0x00; hdr[42] = 0x00; hdr[43] = 0x00;
                int secOff2 = 64 + 8; // header + fixed body
                byte[] body = new byte[8 + ntlmChallenge.length];
                body[0] = 0x09; body[1] = 0x00; // Structure Size = 9
                body[2] = 0x00; body[3] = 0x00; // Session Flags
                body[4] = (byte)(secOff2 & 0xFF); body[5] = (byte)((secOff2 >> 8) & 0xFF);
                body[6] = (byte)(ntlmChallenge.length & 0xFF); body[7] = (byte)((ntlmChallenge.length >> 8) & 0xFF);
                System.arraycopy(ntlmChallenge, 0, body, 8, ntlmChallenge.length);
                Log.i(SyncService.TAG, "smb2 session-setup challenge (step 1)");
                return wrapSmb2(hdr, body);
            } else {
                // Step 2: Accept authentication
                authStep[0] = 0;
                byte[] hdr = buildSmb2Header(req, 0); // STATUS_SUCCESS
                hdr[12] = 0x01; hdr[13] = 0x00;
                hdr[40] = 0x01; hdr[41] = 0x00; hdr[42] = 0x00; hdr[43] = 0x00;
                byte[] body = new byte[8];
                body[0] = 0x09; body[1] = 0x00; // Structure Size = 9
                body[2] = 0x00; body[3] = 0x00; // Session Flags
                body[4] = 0x48; body[5] = 0x00; // Security Buffer Offset
                body[6] = 0x00; body[7] = 0x00; // Security Buffer Length = 0
                Log.i(SyncService.TAG, "smb2 session-setup accept (step 2)");
                return wrapSmb2(hdr, body);
            }
        }

        private static byte[] buildSmb2TreeConnect(byte[] req, boolean isIpc) {
            byte[] hdr = buildSmb2Header(req, 0);
            hdr[12] = 0x03; hdr[13] = 0x00; // Command: Tree Connect
            hdr[36] = 0x01; hdr[37] = 0x00; hdr[38] = 0x00; hdr[39] = 0x00; // Tree ID = 1
            byte[] body = new byte[16];
            body[0] = 0x10; body[1] = 0x00; // Structure Size = 16
            if (isIpc) {
                body[2] = 0x02; // Share Type = Pipe (IPC)
                body[4] = 0x30; body[5] = 0x00; body[6] = 0x00; body[7] = 0x00; // ShareFlags: NO_CACHING
                body[8] = 0x00; body[9] = 0x00; body[10] = 0x00; body[11] = 0x00; // Capabilities = 0
            } else {
                body[2] = 0x01; // Share Type = Disk
                body[4] = 0x00; body[5] = 0x00; body[6] = 0x00; body[7] = 0x00; // ShareFlags = 0
                body[8] = 0x00; body[9] = 0x00; body[10] = 0x00; body[11] = 0x00; // Capabilities = 0
            }
            body[12] = (byte)0xFF; body[13] = 0x01; body[14] = 0x1F; body[15] = 0x00; // Max Access
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildSmb2Create(byte[] req) {
            byte[] hdr = buildSmb2Header(req, 0);
            hdr[12] = 0x05; hdr[13] = 0x00; // Command: Create
            byte[] body = new byte[89 - 1]; // StructureSize 89
            int p = 0;
            body[p++] = 0x59; body[p++] = 0x00; // Structure Size = 89
            body[p++] = 0x01; // OplockLevel = SMB2_OPLOCK_LEVEL_NONE... wait, 0x00
            body[0] = 0x59; body[1] = 0x00;
            body[2] = 0x00; // OplockLevel = NONE
            body[3] = 0x00; // Flags
            body[4] = 0x01; body[5] = 0x00; body[6] = 0x00; body[7] = 0x00; // CreateAction = FILE_OPENED
            // CreationTime (8), LastAccessTime (8), LastWriteTime (8), ChangeTime (8) - all zero
            // AllocationSize (8), EndOfFile (8) - zero
            // FileAttributes (4) = FILE_ATTRIBUTE_DIRECTORY
            body[56] = 0x10; body[57] = 0x00; body[58] = 0x00; body[59] = 0x00;
            // Reserved2 (4)
            // FileId (16) = fake handle
            body[64] = 0x01; body[65] = 0x00; body[66] = 0x00; body[67] = 0x00;
            body[68] = 0x00; body[69] = 0x00; body[70] = 0x00; body[71] = 0x00;
            body[72] = 0x01; body[73] = 0x00; body[74] = 0x00; body[75] = 0x00;
            body[76] = 0x00; body[77] = 0x00; body[78] = 0x00; body[79] = 0x00;
            // CreateContextsOffset (4), CreateContextsLength (4) = 0
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildSmb2Close(byte[] req) {
            byte[] hdr = buildSmb2Header(req, 0);
            hdr[12] = 0x06; hdr[13] = 0x00; // Command: Close
            byte[] body = new byte[60];
            body[0] = 0x3C; body[1] = 0x00; // Structure Size = 60
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildSmb2QueryInfo(byte[] req) {
            byte[] hdr = buildSmb2Header(req, 0);
            hdr[12] = 0x10; hdr[13] = 0x00; // Command: Query Info
            // Return basic file info for a directory
            byte[] info = new byte[40]; // FILE_BASIC_INFORMATION
            info[32] = 0x10; info[33] = 0x00; info[34] = 0x00; info[35] = 0x00; // FileAttributes = DIRECTORY
            byte[] body = new byte[9 - 1 + info.length];
            body[0] = 0x09; body[1] = 0x00; // Structure Size = 9
            int outOff = 64 + 8; // header + fixed body
            body[2] = (byte)(outOff & 0xFF); body[3] = (byte)((outOff >> 8) & 0xFF);
            body[4] = (byte)(info.length & 0xFF); body[5] = (byte)((info.length >> 8) & 0xFF);
            body[6] = 0x00; body[7] = 0x00;
            System.arraycopy(info, 0, body, 8, info.length);
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildSmb2IoctlWithData(byte[] req, byte[] outputData) {
            byte[] hdr = buildSmb2Header(req, 0);
            hdr[12] = 0x0B; hdr[13] = 0x00; // Command: IOCTL
            byte[] body = new byte[48 + outputData.length];
            body[0] = 0x31; body[1] = 0x00; // Structure Size = 49
            // CtlCode
            if (req.length >= 64 + 8) System.arraycopy(req, 64 + 4, body, 4, 4);
            // FileId
            if (req.length >= 64 + 24) System.arraycopy(req, 64 + 8, body, 8, 16);
            // InputOffset (4), InputCount (4) = 0 (at offset 24, 28)
            // OutputOffset = header(64) + body_fixed(48)
            int outOff = 64 + 48;
            body[32] = (byte)(outOff & 0xFF); body[33] = (byte)((outOff >> 8) & 0xFF);
            body[34] = 0x00; body[35] = 0x00;
            // OutputCount
            body[36] = (byte)(outputData.length & 0xFF); body[37] = (byte)((outputData.length >> 8) & 0xFF);
            body[38] = (byte)((outputData.length >> 16) & 0xFF); body[39] = (byte)((outputData.length >> 24) & 0xFF);
            // Flags = 0, Reserved2 = 0
            System.arraycopy(outputData, 0, body, 48, outputData.length);
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildRpcBindAck(int callId) {
            // DCE/RPC Bind Ack for srvsvc
            byte[] ack = new byte[68];
            ack[0] = 0x05; ack[1] = 0x00; // Version 5.0
            ack[2] = 0x0C; // Packet type = Bind Ack
            ack[3] = 0x03; // Flags = First+Last
            ack[4] = 0x10; // Data rep: little-endian
            // Frag length
            ack[8] = (byte)(ack.length & 0xFF); ack[9] = (byte)((ack.length >> 8) & 0xFF);
            // Call ID
            ack[12] = (byte)(callId & 0xFF); ack[13] = (byte)((callId >> 8) & 0xFF);
            ack[14] = (byte)((callId >> 16) & 0xFF); ack[15] = (byte)((callId >> 24) & 0xFF);
            // Max Xmit Frag
            ack[16] = (byte)0xFF; ack[17] = (byte)0xFF;
            // Max Recv Frag
            ack[18] = (byte)0xFF; ack[19] = (byte)0xFF;
            // Assoc Group
            ack[20] = 0x01; ack[21] = 0x00; ack[22] = 0x00; ack[23] = 0x00;
            // Secondary Address length + port (e.g. "\PIPE\srvsvc" = 13 chars + null)
            ack[24] = 0x0E; ack[25] = 0x00; // length = 14
            byte[] port = "\\PIPE\\srvsvc\0".getBytes();
            System.arraycopy(port, 0, ack, 26, Math.min(port.length, 14));
            // Padding to 4-byte boundary after secondary address (26+14=40, already aligned)
            // Num Results = 1
            ack[40] = 0x01;
            // Result[0]: Acceptance (0)
            ack[44] = 0x00; ack[45] = 0x00;
            // Transfer syntax UUID (NDR 32-bit) = 8a885d04-1ceb-11c9-9fe8-08002b104860
            ack[48] = 0x04; ack[49] = 0x5D; ack[50] = (byte)0x88; ack[51] = (byte)0x8A;
            ack[52] = (byte)0xEB; ack[53] = 0x1C;
            ack[54] = (byte)0xC9; ack[55] = 0x11;
            ack[56] = (byte)0x9F; ack[57] = (byte)0xE8;
            ack[58] = 0x08; ack[59] = 0x00; ack[60] = 0x2B; ack[61] = 0x10; ack[62] = 0x48; ack[63] = 0x60;
            // Version = 2.0
            ack[64] = 0x02; ack[65] = 0x00; ack[66] = 0x00; ack[67] = 0x00;
            return ack;
        }

        private static byte[] buildSrvsvcResponse(int callId) {
            // DCE/RPC Response: NetShareEnumAll with one share "TIZ0WN"
            // NDR layout verified against impacket NDRPOINTER/NDRUNION definitions:
            //   Inline: Level, union-tag, Level1-ptr, TotalEntries, ResumeHandle-ptr, ReturnValue
            //   Deferred: Container(EntriesRead, Buffer-ptr), Array(MaxCount, entries), strings
            byte[] shareName = {0x54,0x00,0x49,0x00,0x5A,0x00,0x30,0x00,0x57,0x00,0x4E,0x00,0x00,0x00}; // "TIZ0WN\0"
            byte[] comment = {0x00, 0x00}; // "\0"

            java.io.ByteArrayOutputStream ndr = new java.io.ByteArrayOutputStream();
            try {
                // === INLINE (top-level parameters) ===
                writeLE32(ndr, 1);          // Level = 1
                writeLE32(ndr, 1);          // Union discriminant = 1
                writeLE32(ndr, 0x00020000); // NDRPOINTER referent for LPSHARE_INFO_1_CONTAINER
                writeLE32(ndr, 1);          // TotalEntries = 1
                writeLE32(ndr, 0);          // ResumeHandle ptr = NULL
                writeLE32(ndr, 0);          // WindowsError = ERROR_SUCCESS

                // === DEFERRED: SHARE_INFO_1_CONTAINER (pointee of 0x00020000) ===
                writeLE32(ndr, 1);          // EntriesRead = 1
                writeLE32(ndr, 0x00020001); // NDRPOINTER referent for LPSHARE_INFO_1_ARRAY

                // === DEFERRED: SHARE_INFO_1_ARRAY (pointee of 0x00020001) ===
                writeLE32(ndr, 1);          // MaxCount = 1
                // SHARE_INFO_1[0]:
                writeLE32(ndr, 0x00020002); // LPWSTR referent for shi1_netname
                writeLE32(ndr, 0);          // shi1_type = STYPE_DISKTREE
                writeLE32(ndr, 0x00020003); // LPWSTR referent for shi1_remark

                // === DEFERRED: shi1_netname conformant varying string (pointee of 0x00020002) ===
                int nameChars = shareName.length / 2; // 7
                writeLE32(ndr, nameChars);  // MaxCount
                writeLE32(ndr, 0);          // Offset
                writeLE32(ndr, nameChars);  // ActualCount
                ndr.write(shareName);       // 14 bytes
                ndr.write(new byte[]{0x00, 0x00}); // pad to 4-byte boundary

                // === DEFERRED: shi1_remark conformant varying string (pointee of 0x00020003) ===
                writeLE32(ndr, 1);          // MaxCount
                writeLE32(ndr, 0);          // Offset
                writeLE32(ndr, 1);          // ActualCount
                ndr.write(comment);         // 2 bytes
                ndr.write(new byte[]{0x00, 0x00}); // pad to 4-byte boundary
            } catch (Exception e) {}

            byte[] ndrData = ndr.toByteArray();

            // DCE/RPC Response header (24 bytes)
            byte[] rpc = new byte[24 + ndrData.length];
            rpc[0] = 0x05; // Version 5
            rpc[1] = 0x00; // Minor version 0
            rpc[2] = 0x02; // Packet type = Response
            rpc[3] = 0x03; // Flags = First+Last
            // Data representation (4 bytes) - little-endian
            rpc[4] = 0x10; rpc[5] = 0x00; rpc[6] = 0x00; rpc[7] = 0x00;
            // Frag length (2 bytes LE)
            int fragLen = 24 + ndrData.length;
            rpc[8] = (byte)(fragLen & 0xFF); rpc[9] = (byte)((fragLen >> 8) & 0xFF);
            // Auth length = 0
            rpc[10] = 0x00; rpc[11] = 0x00;
            // Call ID
            rpc[12] = (byte)(callId & 0xFF); rpc[13] = (byte)((callId >> 8) & 0xFF);
            rpc[14] = (byte)((callId >> 16) & 0xFF); rpc[15] = (byte)((callId >> 24) & 0xFF);
            // Alloc hint
            rpc[16] = (byte)(ndrData.length & 0xFF); rpc[17] = (byte)((ndrData.length >> 8) & 0xFF);
            rpc[18] = 0x00; rpc[19] = 0x00;
            // Context ID = 0
            rpc[20] = 0x00; rpc[21] = 0x00;
            // Cancel count, reserved
            rpc[22] = 0x00; rpc[23] = 0x00;
            System.arraycopy(ndrData, 0, rpc, 24, ndrData.length);
            return rpc;
        }

        private static void writeLE32(java.io.ByteArrayOutputStream out, int val) {
            out.write(val & 0xFF);
            out.write((val >> 8) & 0xFF);
            out.write((val >> 16) & 0xFF);
            out.write((val >> 24) & 0xFF);
        }

        private static byte[] buildSmb2Ioctl(byte[] req) {
            byte[] hdr = buildSmb2Header(req, 0); // STATUS_SUCCESS
            hdr[12] = 0x0B; hdr[13] = 0x00; // Command: IOCTL
            // Extract CtlCode and FileId from request
            byte[] body = new byte[49 - 1]; // StructureSize 49
            body[0] = 0x31; body[1] = 0x00; // Structure Size = 49
            body[2] = 0x00; body[3] = 0x00; // Reserved
            // CtlCode (4 bytes) - copy from request if available
            if (req.length >= 64 + 8) {
                System.arraycopy(req, 64 + 4, body, 4, 4); // CtlCode
            }
            // FileId (16 bytes) - copy from request
            if (req.length >= 64 + 24) {
                System.arraycopy(req, 64 + 8, body, 8, 16); // FileId
            }
            // InputOffset (4), InputCount (4) = 0
            // OutputOffset (4) = header + body size
            int outOff = 64 + 48;
            body[32] = (byte)(outOff & 0xFF); body[33] = (byte)((outOff >> 8) & 0xFF);
            body[34] = 0x00; body[35] = 0x00;
            // OutputCount (4) = 0
            // Flags (4), Reserved2 (4) = 0
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildSmb2Error(byte[] req, int status) {
            byte[] hdr = buildSmb2Header(req, status);
            byte[] body = { 0x09, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00 };
            return wrapSmb2(hdr, body);
        }

        private static byte[] buildNegotiateResponse(byte[] req) {
            byte[] hdr = buildSmbHeader(req, 0);
            // WordCount=17, 34 bytes of params
            byte[] params = new byte[35];
            params[0] = 0x11; // WordCount = 17
            params[1] = 0x00; params[2] = 0x00; // DialectIndex = 0
            params[3] = 0x03; // SecurityMode: user-level, plaintext OK
            params[4] = 0x01; params[5] = 0x00; // MaxMpxCount = 1
            params[6] = 0x01; params[7] = 0x00; // MaxVCs = 1
            params[8] = (byte)0xFF; params[9] = (byte)0xFF; params[10] = 0x00; params[11] = 0x00; // MaxBuffer = 65535
            params[12] = (byte)0xFF; params[13] = (byte)0xFF; params[14] = 0x00; params[15] = 0x00; // MaxRaw = 65535
            params[16] = 0x00; params[17] = 0x00; params[18] = 0x00; params[19] = 0x00; // SessionKey
            // Capabilities: raw mode
            params[20] = 0x01; params[21] = 0x00; params[22] = 0x00; params[23] = 0x00;
            // SystemTime (8 bytes) = 0
            // ServerTimeZone (2 bytes) = 0
            // ChallengeLength = 8
            params[32] = 0x08;
            // ByteCount = 8 (challenge only)
            byte[] data = new byte[2 + 8];
            data[0] = 0x08; data[1] = 0x00; // ByteCount = 8
            // 8-byte challenge (fixed)
            data[2] = 0x11; data[3] = 0x22; data[4] = 0x33; data[5] = 0x44;
            data[6] = 0x55; data[7] = 0x66; data[8] = 0x77; data[9] = (byte)0x88;

            int totalPayload = hdr.length + params.length + data.length;
            byte[] pkt = new byte[4 + totalPayload];
            pkt[0] = 0x00;
            pkt[1] = (byte)((totalPayload >> 16) & 0xFF);
            pkt[2] = (byte)((totalPayload >> 8) & 0xFF);
            pkt[3] = (byte)(totalPayload & 0xFF);
            System.arraycopy(hdr, 0, pkt, 4, hdr.length);
            System.arraycopy(params, 0, pkt, 4 + hdr.length, params.length);
            System.arraycopy(data, 0, pkt, 4 + hdr.length + params.length, data.length);
            return pkt;
        }

        private static byte[] buildSessionSetupResponse(byte[] req) {
            byte[] hdr = buildSmbHeader(req, 0);
            hdr[28] = 0x01; hdr[29] = 0x00; // UID = 1
            byte[] body = new byte[]{
                0x03, // WordCount = 3
                0x00, 0x00, // Action = 0 (logged in as user)
                0x00, 0x00, // SecurityBlobLength = 0
                0x00, 0x00, // ByteCount = 0
                0x00, 0x00  // ByteCount data
            };
            int totalPayload = hdr.length + body.length;
            byte[] pkt = new byte[4 + totalPayload];
            pkt[0] = 0x00;
            pkt[1] = (byte)((totalPayload >> 16) & 0xFF);
            pkt[2] = (byte)((totalPayload >> 8) & 0xFF);
            pkt[3] = (byte)(totalPayload & 0xFF);
            System.arraycopy(hdr, 0, pkt, 4, hdr.length);
            System.arraycopy(body, 0, pkt, 4 + hdr.length, body.length);
            return pkt;
        }

        private static byte[] buildTreeConnectResponse(byte[] req) {
            byte[] hdr = buildSmbHeader(req, 0);
            hdr[24] = 0x01; hdr[25] = 0x00; // TID = 1
            // "A:" disk share
            byte[] body = new byte[]{
                0x07, // WordCount = 7
                0x00, 0x00, // OptionalSupport = 0
                (byte)0xFF, 0x01, 0x00, 0x00, // MaxAccessRights
                (byte)0xFF, 0x01, 0x00, 0x00, // GuestMaxAccessRights
                0x00, 0x00, 0x00, 0x00, // reserved
                0x05, 0x00, // ByteCount = 5
                'A', ':', 0x00, // Service = "A:"
                0x00, 0x00  // NativeFileSystem
            };
            int totalPayload = hdr.length + body.length;
            byte[] pkt = new byte[4 + totalPayload];
            pkt[0] = 0x00;
            pkt[1] = (byte)((totalPayload >> 16) & 0xFF);
            pkt[2] = (byte)((totalPayload >> 8) & 0xFF);
            pkt[3] = (byte)(totalPayload & 0xFF);
            System.arraycopy(hdr, 0, pkt, 4, hdr.length);
            System.arraycopy(body, 0, pkt, 4 + hdr.length, body.length);
            return pkt;
        }

        private static byte[] buildErrorResponse(byte[] req, int status) {
            byte[] hdr = buildSmbHeader(req, status);
            byte[] body = new byte[]{ 0x00, 0x00, 0x00 }; // WCT=0, BCC=0
            int totalPayload = hdr.length + body.length;
            byte[] pkt = new byte[4 + totalPayload];
            pkt[0] = 0x00;
            pkt[1] = (byte)((totalPayload >> 16) & 0xFF);
            pkt[2] = (byte)((totalPayload >> 8) & 0xFF);
            pkt[3] = (byte)(totalPayload & 0xFF);
            System.arraycopy(hdr, 0, pkt, 4, hdr.length);
            System.arraycopy(body, 0, pkt, 4 + hdr.length, body.length);
            return pkt;
        }

        private static int readSmb(InputStream in, byte[] buf, int n) {
            int off = 0;
            try {
                while (off < n) {
                    int r = in.read(buf, off, n - off);
                    if (r < 0) return off;
                    off += r;
                }
            } catch (Exception e) { }
            return off;
        }
    }
}

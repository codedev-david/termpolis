#!/usr/bin/env python3
"""fwd_test.py: self-test of fwd.py against a mock HTTPS upstream on loopback. No network, no model.

    python3 fwd_test.py            run every case; prints PASS/FAIL lines and FWDTEST PASS|FAIL
    python3 fwd_test.py --serve-upstream PORT   (mocktest's arm-D session) a plain-http mock upstream
                                                on 127.0.0.1:PORT that answers every POST with SSE

Cases: request bytes in = bytes upstream; response bytes out = bytes upstream sent (JSON, SSE, gzip
SSE); SSE chunks reach the client one by one (not buffered); Host rewritten to the upstream host and
every other header passed; cache_control positions and ttls recorded; usage and message id parsed,
also from a gzip SSE copy; a corrupt gzip body gives usage_parse_error and the client still gets its
bytes; an upstream certificate the system store does not trust is refused (502, upstream_error,
nothing reaches the upstream); and no header value and no block text (planted markers) reaches disk.
Needs the openssl CLI for the throwaway CA.
"""
import gzip
import http.client
import http.server
import json
import os
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
MARK = {"hdr_key": "PLANTHDRKEY7731", "hdr_auth": "PLANTHDRAUTH5519", "hdr_beta": "PLANTHDRBETA2207",
        "text": "PLANTTEXT8842", "sys": "PLANTSYS3390", "tool": "PLANTTOOL6611", "out": "PLANTOUT4471",
        "uid": "PLANTUID9054", "err": "PLANTERR3127"}
GOT = []  # what the upstream received: (path, headers, body)
FAILS = []


def ok(name, cond, detail=""):
    print(("PASS " if cond else "FAIL ") + name + ("" if cond else f"  {detail}"), flush=True)
    if not cond:
        FAILS.append(name)


def sse_events(mid):
    ev = [{"type": "message_start", "message": {"id": mid, "type": "message", "role": "assistant", "model": "m",
                                                "usage": {"input_tokens": 11, "cache_creation_input_tokens": 700,
                                                          "cache_read_input_tokens": 9000, "output_tokens": 1,
                                                          "cache_creation": {"ephemeral_5m_input_tokens": 0, "ephemeral_1h_input_tokens": 700},
                                                          "service_tier": "standard"}}},
          {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}},
          {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": MARK["out"]}},
          {"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 42}},
          {"type": "message_stop"}]
    return [f"event: {e['type']}\ndata: {json.dumps(e)}\n\n".encode() for e in ev]


SENT = {}  # case -> bytes the upstream sent (body, before any chunk framing)


class Up(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n)
        GOT.append((self.path, dict(self.headers.items()), body))
        case = self.path.split("case=")[-1] if "case=" in self.path else "sse"
        if case == "err":
            out = json.dumps({"type": "error", "error": {"type": "overloaded_error", "message": MARK["err"]}}).encode()
            SENT[case] = out
            self.send_response(529)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
            return
        if case == "json":
            out = json.dumps({"id": "msg_json01", "type": "message", "content": [{"type": "text", "text": MARK["out"]}],
                              "usage": {"input_tokens": 5, "output_tokens": 7, "cache_read_input_tokens": 100}}).encode()
            SENT[case] = out
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
            return
        chunks = sse_events("msg_" + case + "01")
        if case in ("gzsse", "badgz"):
            out = gzip.compress(b"".join(chunks)) if case == "gzsse" else b"\x1f\x8b\x08\x00garbage-not-gzip" + MARK["out"].encode()
            SENT[case] = out
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
            return
        SENT[case] = b"".join(chunks)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        for i, c in enumerate(chunks):
            self.wfile.write(b"%x\r\n" % len(c) + c + b"\r\n")
            self.wfile.flush()
            if case == "slow" and i < len(chunks) - 1:
                time.sleep(0.8)
        self.wfile.write(b"0\r\n\r\n")
        self.wfile.flush()


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def make_ca(d):
    def run(*a):
        subprocess.run(a, cwd=d, check=True, capture_output=True)
    run("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2",
        "-subj", "/CN=bench-test-ca", "-addext", "basicConstraints=critical,CA:TRUE",
        "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-addext", "subjectKeyIdentifier=hash")
    run("openssl", "req", "-newkey", "rsa:2048", "-nodes", "-keyout", "srv.key", "-out", "srv.csr", "-subj", "/CN=localhost")
    with open(os.path.join(d, "ext.cnf"), "w") as fh:
        fh.write("subjectAltName=DNS:localhost\nbasicConstraints=critical,CA:FALSE\n"
                 "keyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\n"
                 "subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n")
    run("openssl", "x509", "-req", "-in", "srv.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
        "-out", "srv.pem", "-days", "2", "-extfile", "ext.cnf")


def start_upstream(port, tls_dir=None):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", port), Up)
    srv.daemon_threads = True
    if tls_dir:
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(os.path.join(tls_dir, "srv.pem"), os.path.join(tls_dir, "srv.key"))
        srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def start_fwd(d, name, upstream, cafile=None):
    port = free_port()
    log, pid = os.path.join(d, name + ".jsonl"), os.path.join(d, name + ".pid")
    cmd = [sys.executable, os.path.join(HERE, "fwd.py"), "--port", str(port), "--log", log, "--pid", pid, "--upstream", upstream,
           "--run", "D-test", "--ccv", "9.9.9 (test)"]
    if cafile:
        cmd += ["--cafile", cafile]
    p = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    assert "ready" in p.stdout.readline()
    return p, port, log, pid


def request_body(first_as_list=False):
    """first_as_list: message 0 as a one-block list, and message 1 without its cache_control."""
    first = [{"type": "text", "text": MARK["text"] + " plain"}] if first_as_list else MARK["text"] + " plain"
    a_cc = {} if first_as_list else {"cache_control": {"type": "ephemeral"}}
    return json.dumps({
        "model": "claude-test-model", "max_tokens": 64, "stream": True, "metadata": {"user_id": MARK["uid"]},
        "cache_control": {"type": "ephemeral"},
        "system": [{"type": "text", "text": MARK["sys"], "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
        "tools": [{"name": MARK["tool"], "description": MARK["text"], "input_schema": {"type": "object"}}],
        "messages": [
            {"role": "user", "content": first},
            {"role": "assistant", "content": [{"type": "text", "text": MARK["text"] + " a", **a_cc}]},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "toolu_x",
                                          "content": [{"type": "text", "text": MARK["text"], "cache_control": {"type": "ephemeral"}}]},
                                         {"type": "text", "text": MARK["text"] + " b", "cache_control": {"type": "ephemeral", "ttl": "1h"}}]}]},
        separators=(", ", ": ")).encode()  # unusual spacing: the bytes must still arrive exactly


def post(port, case, body):
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    t0 = time.time()
    c.request("POST", f"/v1/messages?beta=true&case={case}", body=body,
              headers={"Content-Type": "application/json", "x-api-key": MARK["hdr_key"],
                       "Authorization": "Bearer " + MARK["hdr_auth"], "anthropic-beta": MARK["hdr_beta"],
                       "Accept-Encoding": "gzip"})
    r = c.getresponse()
    got, first = bytearray(), None
    while True:
        b = r.read1(65536)
        if not b:
            break
        if first is None:
            first = time.time() - t0
        got.extend(b)
    total = time.time() - t0
    c.close()
    return r.status, bytes(got), first, total, dict(r.getheaders())


def serve_upstream(port):
    srv = start_upstream(port)
    print(f"mock upstream on 127.0.0.1:{port}", flush=True)
    while True:
        time.sleep(3600)


def main():
    if "--serve-upstream" in sys.argv:
        return serve_upstream(int(sys.argv[sys.argv.index("--serve-upstream") + 1]))
    d = tempfile.mkdtemp(prefix="fwdtest-")
    make_ca(d)
    up_port = free_port()
    start_upstream(up_port, d)
    upstream = f"https://localhost:{up_port}"
    p, port, log, pidf = start_fwd(d, "fwd", upstream, cafile=os.path.join(d, "ca.pem"))
    ok("pidfile_written", open(pidf).read().strip() == str(p.pid))
    body = request_body()

    st, got, first, total, hdrs = post(port, "json", body)
    ok("json_status", st == 200, st)
    ok("request_bytes_equal", GOT[-1][2] == body)
    ok("response_bytes_equal_json", got == SENT["json"])
    ok("host_rewritten", GOT[-1][1].get("Host") == f"localhost:{up_port}", GOT[-1][1].get("Host"))
    ok("headers_passed", GOT[-1][1].get("x-api-key") == MARK["hdr_key"] and GOT[-1][1].get("anthropic-beta") == MARK["hdr_beta"]
       and GOT[-1][1].get("Authorization") == "Bearer " + MARK["hdr_auth"])

    st, got, first, total, hdrs = post(port, "slow", body)
    ok("response_bytes_equal_sse", got == SENT["slow"])
    ok("sse_unbuffered", first is not None and first < 0.6 and total > 3.0, f"first={first} total={total}")

    st, got, first, total, hdrs = post(port, "gzsse", body)
    ok("response_bytes_equal_gzip_sse", got == SENT["gzsse"] and hdrs.get("Content-Encoding") == "gzip")

    st, got, first, total, hdrs = post(port, "badgz", body)
    ok("corrupt_gzip_bytes_still_passed", st == 200 and got == SENT["badgz"])

    st, got, first, total, hdrs = post(port, "err", body)
    ok("error_status_and_bytes_passed", st == 529 and got == SENT["err"], st)

    post(port, "json", request_body(first_as_list=True))

    p.send_signal(15)
    p.wait(timeout=10)
    ok("pidfile_removed_on_stop", not os.path.exists(pidf))
    rows = [json.loads(l) for l in open(log)]
    ok("six_rows", len(rows) == 6, len(rows))
    r0 = rows[0]
    ok("schema_fields", all(k in r0 for k in ("v", "run", "uid", "seq", "t0", "t1", "ep", "ccv", "model", "stream", "status",
                                               "err", "keys", "top_cc", "nmsg", "blocks", "usage")) and r0["v"] == 1, sorted(r0))
    ok("run_ccv_ep", r0["run"] == "D-test" and r0["ccv"] == "9.9.9 (test)" and r0["ep"] == "messages", (r0["run"], r0["ccv"], r0["ep"]))
    ok("seq_order_and_times", [r["seq"] for r in rows] == list(range(6)) and all(r["t1"] >= r["t0"] for r in rows))
    ok("keys_top_cc_nmsg", r0["keys"] == sorted(["model", "max_tokens", "stream", "metadata", "cache_control", "system", "tools",
                                                  "messages"]) and r0["top_cc"] == "5m" and r0["nmsg"] == 3, (r0["keys"], r0["top_cc"]))
    ok("uid_hashed", isinstance(r0["uid"], str) and len(r0["uid"]) == 16 and r0["uid"] == rows[1]["uid"])
    lay = [(b["s"], b["mi"], b["r"], b["ty"], b["cc"], b["nb"], b["ccn"]) for b in r0["blocks"]]
    ok("block_layout_cache_prefix_order", lay == [("t", -1, "", "tool", None, 0, 0), ("s", -1, "", "text", "1h", 0, 0),
                                                   ("m", 0, "user", "text", None, 0, 0), ("m", 1, "assistant", "text", "5m", 0, 0),
                                                   ("m", 2, "user", "tool_result", None, 1, 1), ("m", 2, "user", "text", "1h", 0, 0)], lay)
    ok("block_hash_and_size", all(len(b["h"]) == 16 and b["n"] > 0 for b in r0["blocks"]))
    ok("same_block_same_hash_in_session", [b["h"] for b in rows[0]["blocks"]] == [b["h"] for b in rows[1]["blocks"]])
    ok("string_content_hashes_as_text_block", rows[5]["blocks"][2]["h"] == r0["blocks"][2]["h"]
       and rows[5]["blocks"][2]["n"] == r0["blocks"][2]["n"])
    ok("cc_removed_before_hash", rows[5]["blocks"][3]["h"] == r0["blocks"][3]["h"] and rows[5]["blocks"][3]["cc"] is None
       and r0["blocks"][3]["cc"] == "5m")
    ok("usage_json", r0.get("usage") == {"in": 5, "cw": 0, "cr": 100, "out": 7, "cw5": 0, "cw1": 0}, r0.get("usage"))
    ok("message_id", r0.get("message_id") == "msg_json01" and rows[1].get("message_id") == "msg_slow01")
    ok("usage_sse_merged", rows[1].get("usage") == {"in": 11, "cw": 700, "cr": 9000, "out": 42, "cw5": 0, "cw1": 700}, rows[1].get("usage"))
    ok("usage_gzip_sse_from_copy", rows[2].get("usage") == rows[1].get("usage") and rows[2].get("message_id") == "msg_gzsse01")
    ok("usage_parse_error_on_corrupt_gzip", rows[3].get("usage_parse_error") and rows[3].get("usage") is None, rows[3])
    ok("error_type_only", rows[4]["status"] == 529 and rows[4]["err"] == "overloaded_error" and rows[4]["usage"] is None, rows[4])
    raw = open(log, "rb").read()
    leaked = [k for k, v in MARK.items() if v.encode() in raw] + [w for w in ("Bearer", "x-api-key", "anthropic-beta", "localhost") if w.encode() in raw]
    ok("no_header_or_text_on_disk", not leaked, leaked)

    # A second process: new salt, so the same block hashes differently (no cross-session compare).
    p2, port2, log2, _ = start_fwd(d, "fwd2", upstream, cafile=os.path.join(d, "ca.pem"))
    post(port2, "json", body)
    p2.send_signal(15)
    p2.wait(timeout=10)
    r2 = json.loads(open(log2).readline())
    ok("salt_differs_per_session", r2["blocks"][5]["h"] != r0["blocks"][5]["h"] and r2["uid"] != r0["uid"] and r2["seq"] == 0)

    # Certificate verification stays on: the system store does not trust the test CA.
    n_up = len(GOT)
    p3, port3, log3, _ = start_fwd(d, "fwd3", upstream)
    st, got, *_ = post(port3, "json", body)
    p3.send_signal(15)
    p3.wait(timeout=10)
    r3 = json.loads(open(log3).readline())
    ok("bad_cert_refused", st == 502 and r3.get("upstream_error") in ("SSLCertVerificationError", "SSLError") and len(GOT) == n_up, (st, r3))

    print("FWDTEST " + ("PASS" if not FAILS else f"FAIL ({len(FAILS)}: {', '.join(FAILS)})"), flush=True)
    return 1 if FAILS else 0


if __name__ == "__main__":
    sys.exit(main())

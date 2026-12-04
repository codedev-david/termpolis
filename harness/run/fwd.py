#!/usr/bin/env python3
"""fwd.py: the arm-D forwarder (diagnostic arm D, CC234-CHURN; pre-reg section 14). Stdlib only.

Claude Code reaches it via ANTHROPIC_BASE_URL=http://127.0.0.1:<port> (set in D's session env only).
It forwards each request upstream over HTTPS (default https://api.anthropic.com) with the default
SSL context: certificate and hostname verification ON. It is not TLS interception.

Passthrough:
  * the request body goes upstream byte for byte; headers pass as they are, except Host (set to the
    upstream host) and the hop-by-hop headers;
  * the response status, headers (bar hop-by-hop) and body bytes go back as they arrive: read1 and
    flush per chunk, nothing buffered, Content-Encoding left as it is (gzip stays gzip).

Record: one JSON line per request in --log, written after the response ends, in the TOKENLEVERS
round-11 schema (v 1; levers_r11_armd.py reads it). It NEVER writes a header, an auth value or any
text: hashes, positions, byte sizes, key names and usage numbers only.
  v run uid seq t0 t1 ep ccv model stream status err keys top_cc nmsg blocks usage
  blocks, in cache-prefix order (tools, system, then each message's content blocks):
    {s: t|s|m, mi, r, ty, h, n, nb, cc, ccn}; h = first 16 hex of sha256(SALT + canonical JSON of the
    block with every cache_control removed, recursively); n = that JSON's utf-8 length. A string system
    prompt or string content is hashed as the block {"type":"text","text":...}.
  usage {in, cw, cr, out, cw5, cw1}: message_start merged with the final message_delta, parsed from a
    decompressed COPY of the response (gzip/deflate); null unless status 200.
  Extra fields beyond the schema: message_id, req_bytes, resp_bytes, resp_chunks, client_gone,
  usage_parse_error / request_parse_error / upstream_error / upstream_read_error (class names only).
Salt: SALT is random per process (one D session) and held in memory only, so h and uid compare within
a session, never across sessions (pre-reg section 14). err keeps an error.type only if it looks like
one ([a-z_]{1,64}); never a message.

    fwd.py --port 8787 --log ~/run/fwd.jsonl --pid ~/run/fwd.pid --run D-<task> --ccv <claude --version>
           [--upstream https://api.anthropic.com]
           [--cafile F]   (tests only: trust this CA instead of the system store; verification stays on)
"""
import argparse
import gzip
import hashlib
import http.client
import http.server
import json
import os
import re
import secrets
import signal
import ssl
import sys
import threading
import time
import urllib.parse
import zlib

HOP = {"connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer", "upgrade",
       "proxy-authenticate", "proxy-authorization"}
SALT = secrets.token_bytes(32)  # memory only, never written
LOCK = threading.Lock()
ARGS = None
MAX_COPY = 64 << 20


SEQ = [0]
ERR_TYPE = re.compile(r"^[a-z_]{1,64}$")


def canon(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def hx(b):
    """Salted sha256, first 16 hex."""
    return hashlib.sha256(SALT + b).hexdigest()[:16]


def strip_cc(o):
    if isinstance(o, dict):
        return {k: strip_cc(v) for k, v in o.items() if k != "cache_control"}
    if isinstance(o, list):
        return [strip_cc(v) for v in o]
    return o


def has_cc(o):
    if isinstance(o, dict):
        return "cache_control" in o or any(has_cc(v) for v in o.values())
    if isinstance(o, list):
        return any(has_cc(v) for v in o)
    return False


def ttl(cc):
    return str(cc.get("ttl") or "5m") if isinstance(cc, dict) else None


def block(s, mi, r, ty, obj):
    c = canon(strip_cc(obj))
    own = obj.get("cache_control") if isinstance(obj, dict) else None
    nested = has_cc({k: v for k, v in obj.items() if k != "cache_control"}) if isinstance(obj, dict) else has_cc(obj)
    content = obj.get("content") if isinstance(obj, dict) else None
    nb = len(content) if isinstance(obj, dict) and obj.get("type") == "tool_result" and isinstance(content, list) else 0
    return {"s": s, "mi": mi, "r": r, "ty": ty, "h": hx(c), "n": len(c), "nb": nb, "cc": ttl(own), "ccn": 1 if nested else 0}


def as_blocks(v):
    if isinstance(v, str):
        return [{"type": "text", "text": v}]
    return v if isinstance(v, list) else []


def describe(body):
    """The request part of a record: key names, positions, types, hashes, sizes, cache markers."""
    md = body.get("metadata")
    uid = md.get("user_id") if isinstance(md, dict) else None
    out = {"uid": hx(str(uid).encode()) if uid is not None else None,
           "model": body.get("model") if isinstance(body.get("model"), str) else None,
           "stream": bool(body.get("stream")), "keys": sorted(str(k) for k in body),
           "top_cc": ttl(body.get("cache_control")), "nmsg": len(body.get("messages") or []), "blocks": []}
    for t in body.get("tools") or []:
        out["blocks"].append(block("t", -1, "", "tool", t))
    for b in as_blocks(body.get("system")):
        out["blocks"].append(block("s", -1, "", str(b.get("type")) if isinstance(b, dict) else "?", b))
    for i, m in enumerate(body.get("messages") or []):
        if not isinstance(m, dict):
            continue
        role = m.get("role") if m.get("role") in ("user", "assistant") else ""
        for b in as_blocks(m.get("content")):
            out["blocks"].append(block("m", i, role, str(b.get("type")) if isinstance(b, dict) else "?", b))
    return out


def decode(raw, encoding):
    enc = (encoding or "identity").lower().strip()
    if enc == "gzip":
        return gzip.decompress(raw)
    if enc == "deflate":
        try:
            return zlib.decompress(raw)
        except zlib.error:
            return zlib.decompress(raw, -zlib.MAX_WBITS)
    if enc not in ("identity", ""):
        raise ValueError("unsupported content-encoding")
    return raw


def err_type(e):
    t = (e or {}).get("type") if isinstance(e, dict) else None
    return t if isinstance(t, str) and ERR_TYPE.match(t) else (None if t is None else "unrecognized")


def parse_response(raw, encoding, ctype):
    """(message id, usage dict, error type) from a decompressed copy of the response."""
    text = decode(raw, encoding).decode("utf-8")
    if "event-stream" in (ctype or ""):
        mid, usage, err = None, {}, None
        for line in text.splitlines():
            if not line.startswith("data:"):
                continue
            try:
                ev = json.loads(line[5:].strip())
            except ValueError:
                continue
            if ev.get("type") == "message_start":
                msg = ev.get("message") or {}
                mid = msg.get("id")
                usage.update(msg.get("usage") or {})
            elif ev.get("type") == "message_delta":
                usage.update({k: v for k, v in (ev.get("usage") or {}).items() if v is not None})
            elif ev.get("type") == "error":
                err = err_type(ev.get("error"))
        return mid, usage, err
    body = json.loads(text)
    return body.get("id"), body.get("usage") or {}, err_type(body.get("error")) if body.get("type") == "error" else None


def short_usage(u):
    def num(v):
        return v if isinstance(v, (int, float)) and not isinstance(v, bool) else 0
    cc = u.get("cache_creation") if isinstance(u.get("cache_creation"), dict) else {}
    return {"in": num(u.get("input_tokens")), "cw": num(u.get("cache_creation_input_tokens")),
            "cr": num(u.get("cache_read_input_tokens")), "out": num(u.get("output_tokens")),
            "cw5": num(cc.get("ephemeral_5m_input_tokens")), "cw1": num(cc.get("ephemeral_1h_input_tokens"))}


def write(rec):
    line = json.dumps(rec, separators=(",", ":")) + "\n"
    with LOCK, open(ARGS.log, "a") as fh:
        fh.write(line)


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):  # the default logger prints request lines: off
        pass

    def _body(self):
        if "chunked" in (self.headers.get("Transfer-Encoding") or "").lower():
            parts = []
            while True:
                size = int(self.rfile.readline().split(b";")[0].strip(), 16)
                if size == 0:
                    while self.rfile.readline() not in (b"\r\n", b"\n", b""):
                        pass
                    break
                parts.append(self.rfile.read(size))
                self.rfile.readline()
            return b"".join(parts)
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n else b""

    def _any(self):
        t0 = time.time()
        with LOCK:
            seq = SEQ[0]
            SEQ[0] += 1
        body = self._body()
        path = urllib.parse.urlsplit(self.path).path
        ep = path.rstrip("/").rsplit("/", 1)[-1]
        rec = {"v": 1, "run": ARGS.run, "uid": None, "seq": seq, "t0": round(t0, 3), "t1": None, "ep": ep,
               "ccv": ARGS.ccv, "model": None, "stream": False, "status": None, "err": None, "keys": [],
               "top_cc": None, "nmsg": 0, "blocks": [], "usage": None, "req_bytes": len(body)}
        if body:
            try:
                b = json.loads(body)
                if isinstance(b, dict):
                    rec.update(describe(b))
            except Exception as e:
                rec["request_parse_error"] = type(e).__name__
        up = urllib.parse.urlsplit(ARGS.upstream)
        headers = [(k, v) for k, v in self.headers.items() if k.lower() not in HOP and k.lower() != "host"]
        headers.append(("Host", up.netloc))
        if body or self.command in ("POST", "PUT", "PATCH"):
            headers = [(k, v) for k, v in headers if k.lower() != "content-length"] + [("Content-Length", str(len(body)))]
        try:
            if up.scheme == "https":
                ctx = ssl.create_default_context(cafile=ARGS.cafile) if ARGS.cafile else ssl.create_default_context()
                conn = http.client.HTTPSConnection(up.hostname, up.port or 443, context=ctx, timeout=900)
            else:  # tests only: a plain mock upstream on loopback
                if up.hostname not in ("127.0.0.1", "localhost"):
                    raise ValueError("plain http upstream only on loopback")
                conn = http.client.HTTPConnection(up.hostname, up.port or 80, timeout=900)
            conn.putrequest(self.command, self.path, skip_host=True, skip_accept_encoding=True)
            for k, v in headers:
                conn.putheader(k, v)
            conn.endheaders(body if body else None)
            resp = conn.getresponse()
        except Exception as e:
            rec["upstream_error"] = type(e).__name__
            rec["status"], rec["err"], rec["t1"] = 502, "forwarder_upstream_error", round(time.time(), 3)
            write(rec)
            try:
                self.send_response(502)
                self.send_header("Content-Length", "0")
                self.end_headers()
            except Exception:
                pass
            return
        rec["status"] = resp.status
        length = resp.getheader("Content-Length")
        self.send_response_only(resp.status, resp.reason)
        for k, v in resp.getheaders():
            if k.lower() not in HOP:
                self.send_header(k, v)
        chunked = length is None and self.command != "HEAD" and resp.status not in (204, 304)
        if chunked:
            self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        copy, n_out, n_chunks, client_gone = bytearray(), 0, 0, False
        while True:
            try:
                buf = resp.read1(65536)
            except Exception as e:
                rec["upstream_read_error"] = type(e).__name__
                break
            if not buf:
                break
            n_out += len(buf)
            n_chunks += 1
            if len(copy) < MAX_COPY:
                copy.extend(buf)
            if client_gone:
                continue
            try:
                if chunked:
                    self.wfile.write(b"%x\r\n" % len(buf) + buf + b"\r\n")
                else:
                    self.wfile.write(buf)
                self.wfile.flush()
            except Exception:
                client_gone = True
                rec["client_gone"] = True
        if chunked and not client_gone:
            try:
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except Exception:
                rec["client_gone"] = True
        conn.close()
        rec["t1"] = round(time.time(), 3)
        rec["resp_bytes"], rec["resp_chunks"] = n_out, n_chunks
        if ep in ("messages", "count_tokens") or resp.status != 200:
            try:
                mid, usage, err = parse_response(bytes(copy), resp.getheader("Content-Encoding"), resp.getheader("Content-Type"))
                rec["err"] = err
                if resp.status == 200 and ep == "messages":
                    rec["message_id"] = mid if isinstance(mid, str) and mid.startswith("msg_") else None
                    rec["usage"] = short_usage(usage)
            except Exception as e:
                rec["usage_parse_error"] = type(e).__name__
        write(rec)

    do_POST = do_GET = do_PUT = do_PATCH = do_DELETE = do_HEAD = do_OPTIONS = _any


def main():
    global ARGS
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--log", required=True)
    ap.add_argument("--pid", required=True)
    ap.add_argument("--upstream", default="https://api.anthropic.com")
    ap.add_argument("--cafile")
    ap.add_argument("--run", default="D")
    ap.add_argument("--ccv")
    ARGS = ap.parse_args()
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", ARGS.port), Handler)
    srv.daemon_threads = True

    def bye(*_):
        threading.Thread(target=srv.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, bye)
    signal.signal(signal.SIGINT, bye)
    with open(ARGS.pid, "w") as fh:
        fh.write(str(os.getpid()))
    print(f"fwd ready on 127.0.0.1:{ARGS.port}", flush=True)
    try:
        srv.serve_forever(poll_interval=0.5)
    finally:
        srv.server_close()
        try:
            os.remove(ARGS.pid)
        except OSError:
            pass


if __name__ == "__main__":
    sys.exit(main())

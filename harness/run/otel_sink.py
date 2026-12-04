#!/usr/bin/env python3
"""OTLP/HTTP JSON sink for Claude Code's telemetry (both arms, measurement only).

    python3 otel_sink.py <out.jsonl> [port=4318]

Listens on 127.0.0.1 only. Every POST body (one OTLP export, e.g. /v1/logs) is written as one
JSONL line, compacted, which is what analysis/usage.py read_otel() expects. Non-JSON bodies are
counted in <out>.rejects and answered 400 so a protobuf misconfiguration shows up at once.
"""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

OUT = sys.argv[1]
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 4318
LOCK = threading.Lock()


class H(BaseHTTPRequestHandler):
    def do_POST(self):
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        try:
            body = json.loads(raw.decode("utf-8"))
        except Exception:
            with LOCK, open(OUT + ".rejects", "a", encoding="utf-8") as fh:
                fh.write(json.dumps({"path": self.path, "type": self.headers.get("Content-Type"), "bytes": len(raw)}) + "\n")
            self.send_response(400)
            self.end_headers()
            return
        with LOCK, open(OUT, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(body, separators=(",", ":")) + "\n")
        out = b"{}"
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def log_message(self, *a):  # quiet
        pass


if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    print(f"otel sink on 127.0.0.1:{PORT} -> {OUT}", flush=True)
    srv.serve_forever()

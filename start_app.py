import functools
import http.server
import mimetypes
import socket
import socketserver
import sys
from pathlib import Path

WWW_DIR = Path(__file__).resolve().parent / "www"
DEFAULT_PORT = 8080

mimetypes.add_type("application/manifest+json", ".webmanifest")
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")


def get_lan_ip() -> str:
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()


class ReusableTCPServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True


def main() -> None:
    if not WWW_DIR.exists():
        print(f"Xato: {WWW_DIR} papkasi topilmadi.")
        sys.exit(1)

    port = int(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PORT
    handler = functools.partial(QuietHandler, directory=str(WWW_DIR))

    server = None
    for candidate in (port, port + 1, port + 2, 0):
        try:
            server = ReusableTCPServer(("0.0.0.0", candidate), handler)
            port = server.server_address[1]
            break
        except OSError:
            continue

    if server is None:
        print("Serverni ishga tushirishda xatolik yuz berdi.")
        sys.exit(1)

    lan_ip = get_lan_ip()
    print("=" * 60)
    print("RentgenTest mobil ilovasi ishga tushdi!")
    print(f"Kompyuterda ochish:         http://localhost:{port}")
    print(f"Android / iPhone (Wi-Fi):   http://{lan_ip}:{port}")
    print("=" * 60)
    print("Telefonda ochish uchun kompyuter va telefon bitta Wi-Fi ga ulangan bo'lishi kerak.")
    print("To'xtatish uchun Ctrl+C bosing.")

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer to'xtatildi.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()

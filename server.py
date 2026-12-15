#!/usr/bin/env python3
"""Static offline-app preview. No game state or AI requests leave the browser."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import os, argparse

os.chdir(Path(__file__).resolve().parent)
landing_page='index.html'
class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def do_GET(self):
        if self.path.split('?')[0] == '/':self.path='/'+landing_page
        if self.path.split('?')[0] == '/favicon.ico':
            self.send_response(204); self.end_headers(); return
        super().do_GET()

if __name__ == '__main__':
    parser=argparse.ArgumentParser();parser.add_argument('--page',choices=['index.html','analysis.html','fast-move.html','fast-move-demo.html'],default='index.html');args=parser.parse_args();landing_page=args.page
    port = int(os.environ.get('PORT', '3000'))
    server = ThreadingHTTPServer(('0.0.0.0', port), Handler)
    print(f'GRAVITY FOUR ready on 0.0.0.0:{port}', flush=True)
    server.serve_forever()

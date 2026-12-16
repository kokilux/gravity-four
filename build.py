#!/usr/bin/env python3
"""Build the WASM engine and a fully offline, single-file HTML application."""
from pathlib import Path
from html import escape
from urllib.parse import urlsplit
import argparse, base64, shutil, subprocess
ROOT = Path(__file__).resolve().parent

def build_engine():
    clang = shutil.which('clang-19') or shutil.which('clang')
    if not clang:
        raise SystemExit('Install clang + lld, or use the bundled engine.wasm.')
    exports = ['initialize', 'set_size', 'get_size', 'get_window_count', 'search', 'get_input_pointer', 'get_pv_pointer',
               'get_pv_length', 'get_best', 'get_score', 'get_depth',
               'get_reason', 'get_proven', 'get_nodes', 'get_proof_nodes', 'get_certificate', 'set_decision_policy', 'get_forced_move', 'get_elapsed']
    cmd = [clang, '--target=wasm32', '-O3', '-std=c11', '-ffreestanding',
           '-fno-builtin', '-nostdlib', str(ROOT/'src/engine.c'),
           '-Wl,--no-entry', '-Wl,--export-memory', '-Wl,-z,stack-size=1048576',
           '-Wl,--initial-memory=16777216', '-Wl,--max-memory=33554432', '-Wl,--strip-all']
    cmd += ['-Wl,--export='+x for x in exports]
    cmd += ['-o', str(ROOT/'src/engine.wasm')]
    subprocess.run(cmd, check=True)

def build_html(pages=False, analysis_api=None):
    wasm = base64.b64encode((ROOT/'src/engine.wasm').read_bytes()).decode()
    geometry = (ROOT/'src/geometry.js').read_text()
    strong_js = (ROOT/'src/strong-js.js').read_text()
    worker = geometry + '\n' + strong_js + '\n' + (ROOT/'src/worker.js').read_text().replace('__WASM_BASE64__', wasm)
    main_engine = (ROOT/'src/main-engine.js').read_text().replace('__WASM_BASE64__', wasm)
    editor = (ROOT/'src/editor.js').read_text()
    html = (ROOT/'src/template.html').read_text()
    replacements = {
        '__STYLE__': (ROOT/'src/style.css').read_text(),
        '__WORKER__': worker,
        '__CLIENT__': geometry + '\n' + strong_js + '\n' + main_engine + '\n' + editor + '\n' + (ROOT/'src/app.js').read_text(),
    }
    for key, text in replacements.items():
        html = html.replace(key, text)
    output = ROOT/'docs' if pages else ROOT
    output.mkdir(exist_ok=True)
    analysis_html = html.replace('<body>', '<body data-start-mode="analysis">', 1)
    entries = {
        'index.html': html,
        'analysis.html': analysis_html,
        'fast-move.html': analysis_html.replace('data-start-mode="analysis"', 'data-start-mode="analysis" data-auto-play="true"', 1),
        'fast-move-demo.html': analysis_html.replace('data-start-mode="analysis"', 'data-start-mode="analysis" data-auto-play="true" data-demo="must-block"', 1),
    }
    if pages:
        (output/'.nojekyll').touch()
    for name, document in entries.items():
        if pages:
            attributes = ' data-browser-only'
            if analysis_api:
                attributes += f' data-analysis-api="{escape(analysis_api, quote=True)}"'
            document = document.replace('<body', '<body' + attributes, 1)
        (output/name).write_text(document)
    print('Position lab:', output/'analysis.html')
    print('Offline application:', output/'index.html', f'({len(html.encode()):,} bytes)')

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--html-only', action='store_true')
    parser.add_argument('--pages', action='store_true', help='Write the static GitHub Pages build to docs/')
    parser.add_argument('--analysis-api', help='HTTPS origin of the authenticated shared analysis API')
    args = parser.parse_args()
    if args.analysis_api:
        api = urlsplit(args.analysis_api)
        if not args.pages or api.scheme != 'https' or not api.hostname or api.username or api.password or api.path not in ('', '/') or api.query or api.fragment:
            parser.error('--analysis-api requires --pages and an HTTPS origin')
    if not args.html_only: build_engine()
    build_html(pages=args.pages, analysis_api=args.analysis_api.rstrip('/') if args.analysis_api else None)

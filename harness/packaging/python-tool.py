"""Entrypoints without virtualenv launchers that embed development-machine paths."""
import os
from pathlib import Path
import sys


def use_declared_html_encoding():
    from bs4.dammit import EncodingDetector
    from scrapling.engines.toolbelt.convertor import ResponseFactory
    from w3lib.encoding import read_bom, resolve_encoding

    from_http = ResponseFactory.from_http_request

    def parse_response(response, parser_arguments, meta=None):
        # Scrapling 0.5 defaults to UTF-8 even when an older court page declares GB2312 in its HTML.
        mime = response.headers.get('content-type', '').split(';', 1)[0].strip().lower()
        if mime == 'text/html' and not response.charset_encoding and 'encoding' not in parser_arguments:
            prefix = response.content[:8192]
            encoding, _ = read_bom(prefix)
            if not encoding:
                declared = EncodingDetector.find_declared_encoding(prefix, is_html=True, search_entire_document=True)
                encoding = resolve_encoding(declared) if declared else None
            if encoding:
                parser_arguments = {**parser_arguments, 'encoding': encoding}
        return from_http(response, parser_arguments, meta)

    ResponseFactory.from_http_request = staticmethod(parse_response)


tool=sys.argv.pop(1)
if tool=='scrapling':
    if 'mcp' in sys.argv:
        use_declared_html_encoding()
    if 'mcp' in sys.argv and '--executable-path' not in sys.argv:
        candidates=[Path(os.environ.get('PROGRAMFILES','C:/Program Files'))/'Google/Chrome/Application/chrome.exe',
                    Path(os.environ.get('PROGRAMFILES(X86)','C:/Program Files (x86)'))/'Microsoft/Edge/Application/msedge.exe',
                    Path(os.environ.get('LOCALAPPDATA',''))/'Google/Chrome/Application/chrome.exe']
        browser=next((p for p in candidates if p.is_file()),None)
        if browser:sys.argv.extend(['--executable-path',str(browser)])
    from scrapling.cli import main
elif tool=='windows':
    from windows_mcp.__main__ import main
else:raise SystemExit('Unknown tool')
main()

"""Exercise the packaged Scrapling MCP entrypoint against local legacy HTML."""
import asyncio
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from threading import Thread
import unittest

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


class LegacyPage(BaseHTTPRequestHandler):
    def do_GET(self):
        # Older court pages can put the encoding declaration in a nested document.
        markup = ('<html><body><html><head><meta http-equiv=Content-Type content="text/html; charset=gb2312">'
                  '</head><body><p>第二十条　公开原文。</p><p>其他条文。</p></body></html></body></html>')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8' if self.path == '/utf8' else 'text/html')
        self.end_headers()
        self.wfile.write(markup.encode('utf-8' if self.path == '/utf8' else 'gb2312'))

    def log_message(self, *args):
        pass


class ScraplingCharsetTests(unittest.TestCase):
    def test_static_fetch_honors_http_charset_then_html_declaration(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), LegacyPage)
        Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

        async def check():
            launcher = Path(__file__).with_name('python-tool.py')
            runtime = Path(os.environ['QX_TEST_APP']) / 'runtime' / 'scrapling' / 'python.exe'
            params = StdioServerParameters(command=str(runtime), args=['-B', str(launcher), 'scrapling', 'mcp'])
            async with stdio_client(params) as streams, ClientSession(*streams) as client:
                await client.initialize()
                for path in ('/gb', '/utf8'):
                    result = await client.call_tool('make_request', {
                        'url': f'http://127.0.0.1:{server.server_port}{path}', 'extraction_type': 'text', 'retries': 1,
                        'css_selector': 'p:contains("第二十条")',
                    })
                    self.assertFalse(result.is_error, result.content)
                    returned = ''.join(json.loads(result.content[0].text)['content'])
                    self.assertEqual(returned, '第二十条　公开原文。')
        asyncio.run(check())


if __name__ == '__main__':
    unittest.main()

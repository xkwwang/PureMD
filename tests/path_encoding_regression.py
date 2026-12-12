# -*- coding: utf-8 -*-
"""回归：路径在渲染/导出管线里保持源文件原样，不被 markdown-it 的 encodeURI 改写。

根因背景：markdown-it 默认 normalizeLink=encodeURI，把中文路径变成 %E7%A3%81...，
导致 ① 渲染时按原始路径查图片映射落空（图不显示）② 保存时把编码写回 .md。
根治：JS 模板与 Python 导出端都把 normalizeLink 置为恒等。

本测试不启动 exe（避免 CDP 竞态），直接断言 markdown-it 渲染结果与映射命中。
"""
import os
import re
import sys

ROOT = r"D:\00. APP\PureMD"
sys.path.insert(0, ROOT)
import md2docx  # noqa: E402

spec = None
import importlib.util  # noqa: E402
_spec = importlib.util.spec_from_file_location("pmx", os.path.join(ROOT, "open_md_preview.pyw"))
pm = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(pm)

passed = failed = 0


def ck(cond, msg):
    global passed, failed
    if cond:
        passed += 1
        print("PASS", msg)
    else:
        failed += 1
        print("FAIL", msg)


md = md2docx._make_md()

# 1) 路径保持原样（根治点）
cases = [
    ("中文图片", "![x](磁铁矿研究/图一.png)", 'src="磁铁矿研究/图一.png"'),
    ("中文链接", "[x](磁铁矿研究/a.png)", 'href="磁铁矿研究/a.png"'),
    ("file 链接", "[x](file:///F:/a.xlsx)", 'href="file:///F:/a.xlsx"'),
    ("http 链接", "[x](http://example.com/a%20b)", 'href="http://example.com/a%20b"'),
    ("锚点", "[x](#标题)", 'href="#标题"'),
]
for name, src, expect in cases:
    ck(expect in md.render(src).strip(), name + "：路径保持原样")

# 2) 危险协议仍被拒绝（安全性未被根治改动破坏）
for name, src in [("javascript", "[x](javascript:alert(1))"), ("data", "[x](data:text/html,x)")]:
    ck("<a " not in md.render(src).strip(), name + " 协议仍被拒绝")

# 3) 真实文档：21 张含中文绝对路径的图片，映射全部直接命中（无需 decodeURI）
real = r"C:\Antigravity\透辉石研究\透辉石与磁铁矿研究进展总结_仿张超模板.md"
if os.path.isfile(real):
    text = open(real, encoding="utf-8").read()
    mapping = pm._inline_local_images(text, real)
    srcs = re.findall(r'<img[^>]*?src="([^"]+)"', md.render(text))
    direct = sum(1 for s in srcs if s in mapping)
    ck(len(srcs) == 21 and direct == 21, "真实文档：21 张图片路径原样命中映射（%d/%d）" % (direct, len(srcs)))
else:
    print("SKIP 真实文档不存在：", real)

# 4) 两端模板的 normalizeLink 恒等配置都在
tmpl = open(os.path.join(ROOT, "mdpreview", "template.html"), encoding="utf-8").read()
ck("md.normalizeLink = function (url) { return url; }" in tmpl, "JS 模板含 normalizeLink 恒等配置")

print("\n== RESULT: %d passed, %d failed ==" % (passed, failed))
sys.exit(1 if failed else 0)

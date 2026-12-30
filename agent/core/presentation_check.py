"""Bounded read-only PPTX checks. No macros, external links or Office processes."""
from __future__ import annotations

from hashlib import sha256
import os
from pathlib import Path
import posixpath
import re
import time
from urllib.parse import unquote
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile
import zlib

P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
REL = "{http://schemas.openxmlformats.org/package/2006/relationships}"
CT = "{http://schemas.openxmlformats.org/package/2006/content-types}"
MIB = 1024 * 1024


def inspect_pptx(path: Path) -> int:
    """Verify the package and slide references, without claiming visual quality."""
    if path.stat().st_size > 100 * MIB:
        raise ValueError("演示文稿超过检查上限")
    with ZipFile(path) as archive:
        parts = archive.infolist()
        if (len(parts) > 5000 or sum(p.file_size for p in parts) > 256 * MIB
                or len(set(archive.namelist())) != len(parts)):
            raise ValueError("PPTX 包过大或存在重复部件")

        def xml(name):
            if archive.getinfo(name).file_size > 8 * MIB:
                raise ValueError("XML 部件过大")
            data = archive.read(name)
            if b'<!DOCTYPE' in data or b'\x00' in data:
                raise ValueError("不支持的 XML")
            return ET.fromstring(data)

        def targets(name, kind, folder):
            rels = xml(name)
            if rels.tag != REL+'Relationships':
                raise ValueError("无效的关系文件")
            return {rel.attrib['Id']:posixpath.normpath(posixpath.join(folder, unquote(rel.attrib['Target']))).lstrip('/')
                    for rel in rels.findall(REL+'Relationship')
                    if rel.get('Type') == R[1:-1]+'/'+kind and rel.get('TargetMode','Internal') == 'Internal'}

        types = {part.attrib['PartName']:part.attrib['ContentType']
                 for part in xml('[Content_Types].xml').findall(CT+'Override')}
        if ('ppt/presentation.xml' not in targets('_rels/.rels','officeDocument','').values()
                or not types.get('/ppt/presentation.xml','').endswith('.presentation.main+xml')):
            raise ValueError("PPTX 缺少主文档")
        document = xml('ppt/presentation.xml')
        slides = document.findall(P+'sldIdLst/'+P+'sldId')
        if document.tag != P+'presentation' or not 1 <= len(slides) <= 500:
            raise ValueError("幻灯片数量无效")
        links = targets('ppt/_rels/presentation.xml.rels','slide','ppt')
        seen = set()
        for slide in slides:
            name = links[slide.attrib[R+'id']]
            if name in seen or not types.get('/'+name,'').endswith('.slide+xml'):
                raise ValueError("幻灯片引用无效")
            seen.add(name)
            page = xml(name)
            if page.tag != P+'sld' or page.find(P+'cSld/'+P+'spTree') is None:
                raise ValueError("幻灯片内容损坏")
            folder, filename = posixpath.split(name)
            refs = {node.attrib[R+'embed'] for node in page.iter() if R+'embed' in node.attrib}
            if refs:
                resources = xml(posixpath.join(folder,'_rels',filename+'.rels'))
                embedded = {rel.attrib['Id']:rel.attrib['Target'] for rel in resources.findall(REL+'Relationship')
                            if rel.get('TargetMode','Internal') == 'Internal'}
                for ref in refs:
                    target = posixpath.normpath(posixpath.join(folder,unquote(embedded[ref]))).lstrip('/')
                    if archive.getinfo(target).file_size == 0:
                        raise ValueError("嵌入资源为空")
        if archive.testzip() is not None:
            raise ValueError("PPTX 完整性错误")
        return len(slides)


def deck_snapshot(root):
    """Include ignored output folders. Never follow worktree links or expose paths in task metadata."""
    result = {}
    total = 0
    for current, dirs, files in os.walk(root, followlinks=False):
        folder = Path(current)
        dirs[:] = [d for d in dirs if d not in {'.git','node_modules','.venv','venv','__pycache__','.runtime'}
                   and not (folder/d).is_symlink() and not getattr(folder/d,'is_junction',lambda: False)()]
        for name in files:
            if not name.lower().endswith('.pptx') or name.startswith('~$'):
                continue
            path = folder/name
            if path.is_symlink() or not path.resolve().is_relative_to(root.resolve()) or not path.is_file():
                continue
            total += path.stat().st_size
            if total > 100 * MIB or len(result) >= 100:
                raise ValueError("PPTX 文件超过独立检查范围")
            digest = sha256()
            with path.open('rb') as handle:
                for block in iter(lambda:handle.read(65536), b''):
                    digest.update(block)
            result[path.relative_to(root).as_posix()] = digest.hexdigest()
    return result


def fingerprints(decks):
    return {sha256(name.encode()).hexdigest():digest for name,digest in decks.items()}


def requests_deck(goal):
    return bool(re.search(r'(?:生成|制作|导出|创建|新建|写一份|\bcreate|\bgenerate|\bexport|\bmake).{0,60}?(?:pptx?(?![a-z])|powerpoint|幻灯片|演示文稿)', goal, re.I)
                and not re.search(r'(?:不需要|不要|禁止|如何|怎么|how to|do not).{0,15}?(?:生成|制作|创建|导出|create|generate|make)',goal,re.I))


def check_decks(root, before, decks, goal=''):
    changed = [name for name, digest in decks.items() if before.get(sha256(name.encode()).hexdigest()) != digest]
    if not changed and not requests_deck(goal):
        return []
    started = time.monotonic()
    record = {"command":"PPTX structure"}
    try:
        if not changed:
            raise ValueError("未找到新建或更新的演示文稿")
        count = sum(inspect_pptx(root/name) for name in changed)
        return [{**record,"duration_ms":round((time.monotonic()-started)*1000),"ok":True,"category":"passed",
                 "summary":f"{len(changed)} 份 PPTX 共 {count} 页，结构和文件完整性通过，未检查视觉排版"}]
    except (BadZipFile, KeyError, OSError, ET.ParseError, ValueError, RuntimeError, zlib.error, EOFError):
        return [{**record,"duration_ms":round((time.monotonic()-started)*1000),"ok":False,"category":"assertion",
                 "summary":"PPTX 文件结构或完整性检查失败" if changed else "未找到新建或更新的演示文稿"}]

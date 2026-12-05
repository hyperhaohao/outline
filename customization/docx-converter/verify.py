"""Reject malformed OOXML and dangling internal relationships before delivery."""
import sys
import posixpath
import struct
import zlib
from zipfile import ZipFile
from lxml import etree

with ZipFile(sys.argv[1]) as archive:
    names = set(archive.namelist())
    if "[Content_Types].xml" not in names or "word/document.xml" not in names:
        raise ValueError("Missing Word package components")
    if len(names) > 10000 or sum(item.file_size for item in archive.infolist()) > 200 * 1024 * 1024:
        raise ValueError("Word package exceeds limits")
    if archive.testzip() is not None:
        raise ValueError("Word package checksum failed")
    parser = etree.XMLParser(resolve_entities=False, no_network=True)
    for name in names:
        if name.startswith("word/media/") and name.endswith(".png"):
            image = archive.read(name)
            if not image.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Invalid PNG resource")
            offset = 8
            while offset < len(image):
                size = struct.unpack(">I", image[offset:offset + 4])[0]
                chunk = image[offset + 4:offset + 8 + size]
                expected = struct.unpack(">I", image[offset + 8 + size:offset + 12 + size])[0]
                if zlib.crc32(chunk) & 0xffffffff != expected:
                    raise ValueError("PNG resource checksum failed")
                offset += 12 + size
        if not name.endswith((".xml", ".rels")):
            continue
        root = etree.fromstring(archive.read(name), parser)
        if name.endswith(".rels"):
            source_directory = posixpath.dirname(posixpath.dirname(name))
            for relation in root:
                if relation.get("TargetMode") == "External":
                    continue
                target = relation.get("Target", "")
                resolved = posixpath.normpath(posixpath.join(source_directory, target)).lstrip("/")
                if not target or resolved.startswith("../") or resolved not in names:
                    raise ValueError("Dangling Word relationship")

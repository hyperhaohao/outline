"""Build a Word style reference from Pandoc's own default document."""
import subprocess
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from lxml import etree as ET

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
ET.register_namespace("w", W)
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
ET.register_namespace("r", R)
def tag(name):
    return f"{{{W}}}{name}"
def element(parent, name, **attrs):
    node = parent.find(tag(name))
    if node is None:
        node = ET.SubElement(parent, tag(name))
    for key, value in attrs.items():
        node.set(tag(key), str(value))
    return node

Path("/tmp/default.docx").write_bytes(subprocess.check_output(["pandoc", "--print-default-data-file", "reference.docx"]))
with ZipFile("/tmp/default.docx") as source, ZipFile("/app/reference.docx", "w", ZIP_DEFLATED) as target:
    for info in source.infolist():
        data = source.read(info.filename)
        if info.filename == "word/styles.xml":
            root = ET.fromstring(data)
            for style in root.findall(tag("style")):
                sid = style.get(tag("styleId"), "")
                props = element(style, "rPr")
                element(props, "rFonts", ascii="Times New Roman", hAnsi="Times New Roman", eastAsia="黑体" if sid.startswith("Heading") or sid == "Title" else "宋体")
                if sid in ("Normal", "BodyText", "FirstParagraph", "Compact"):
                    element(props, "sz", val=22)
                    element(props, "szCs", val=22)
            data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        if info.filename == "word/document.xml":
            root = ET.fromstring(data)
            section = root.find(f".//{tag('sectPr')}")
            if section is not None:
                footer_ref = element(section, "footerReference", type="default")
                footer_ref.set(f"{{{R}}}id", "ruimaPageFooter")
                element(section, "pgSz", w=11906, h=16838)
                element(section, "pgMar", top=1417, bottom=1417, left=1417, right=1417, header=708, footer=708, gutter=0)
            data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        if info.filename == "word/_rels/document.xml.rels":
            root = ET.fromstring(data)
            ET.SubElement(root, "{http://schemas.openxmlformats.org/package/2006/relationships}Relationship", {"Id": "ruimaPageFooter", "Type": R + "/footer", "Target": "ruima-footer.xml"})
            data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        if info.filename == "[Content_Types].xml":
            root = ET.fromstring(data)
            ET.SubElement(root, "{http://schemas.openxmlformats.org/package/2006/content-types}Override", {"PartName": "/word/ruima-footer.xml", "ContentType": "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"})
            data = ET.tostring(root, encoding="utf-8", xml_declaration=True)
        target.writestr(info, data)
    footer = ET.Element(tag("ftr"))
    paragraph = element(footer, "p")
    element(element(paragraph, "pPr"), "jc", val="center")
    field = element(paragraph, "fldSimple", instr="PAGE")
    run = element(field, "r")
    element(run, "t").text = "1"
    target.writestr("word/ruima-footer.xml", ET.tostring(footer, encoding="utf-8", xml_declaration=True))
Path("/tmp/default.docx").unlink()

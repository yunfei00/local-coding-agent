from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from zipfile import ZipFile

from agent.core.presentation_check import CT, P, R, REL, check_decks, deck_snapshot, fingerprints


class PresentationChecks(TestCase):
    def test_slide_and_embedded_files_must_exist(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            path = root / "汇报.pptx"
            parts = {
                "[Content_Types].xml": f'<Types xmlns="{CT[1:-1]}">'
                    '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>'
                    '<Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
                "_rels/.rels": f'<Relationships xmlns="{REL[1:-1]}"><Relationship Id="doc" Type="{R[1:-1]}/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
                "ppt/presentation.xml": f'<presentation xmlns="{P[1:-1]}" xmlns:r="{R[1:-1]}"><sldIdLst><sldId id="256" r:id="one"/></sldIdLst></presentation>',
                "ppt/_rels/presentation.xml.rels": f'<Relationships xmlns="{REL[1:-1]}"><Relationship Id="one" Type="{R[1:-1]}/slide" Target="slides/slide1.xml"/></Relationships>',
                "ppt/slides/_rels/slide1.xml.rels": f'<Relationships xmlns="{REL[1:-1]}"><Relationship Id="pic" Type="{R[1:-1]}/image" Target="../media/image.png"/></Relationships>',
                "ppt/slides/slide1.xml": f'<sld xmlns="{P[1:-1]}" xmlns:r="{R[1:-1]}"><cSld><spTree><pic r:embed="pic"/></spTree></cSld></sld>',
            }
            for missing in ("ppt/slides/slide1.xml","ppt/media/image.png",None):
                with ZipFile(path,"w") as archive:
                    from PIL import Image
                    from io import BytesIO
                    image = BytesIO()
                    Image.new("RGB",(10,10),"blue").save(image,format="PNG")
                    for key, content in {**parts,"ppt/media/image.png":image.getvalue()}.items():
                        if key != missing:
                            archive.writestr(key,content)
                decks = deck_snapshot(root)
                self.assertEqual(check_decks(root,{},decks)[0]["ok"], missing is None)
                self.assertEqual(check_decks(root,fingerprints(decks),decks),[])
            self.assertFalse(check_decks(root,{},{},"请生成一份 PPT")[0]["ok"])
            self.assertEqual(check_decks(root,{},{},"如何生成 PPT？"),[])

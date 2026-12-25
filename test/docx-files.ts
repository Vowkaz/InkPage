import JSZip from 'jszip'
import { NAMESPACES, R, W } from '../server/docx-xml.ts'

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const NS = Object.entries(NAMESPACES).map(([p, u]) => `xmlns:${p}="${u}"`).join(' ')
export const p = (text: string, ppr = '', rpr = '') => `<w:p w:rsidR="00AB12CD">${ppr && `<w:pPr>${ppr}</w:pPr>`}<w:r>${rpr && `<w:rPr>${rpr}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`
const MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml'

/** A small .docx, written the way Word does it. */
export async function docx(body: string, o: { header?: string; numbering?: string; styles?: string; parts?: Record<string, string> } = {}): Promise<Buffer> {
  const zip = new JSZip()
  const rel = (id: string, type: string, target: string, more = '') => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"${more}/>`
  zip.file('[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="${MAIN}.document.main+xml"/></Types>`)
  zip.file('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('rId1', 'officeDocument', 'word/document.xml')}</Relationships>`)
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rel('rId1', 'styles', 'styles.xml')}${rel('rId2', 'image', 'media/image1.png')}${rel('rId3', 'hyperlink', 'https://example.com/a?b=1&amp;c=2', ' TargetMode="External"')}${o.header ? rel('rId4', 'header', 'header1.xml') : ''}${o.numbering ? rel('rId5', 'numbering', 'numbering.xml') : ''}</Relationships>`)
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body}<w:sectPr w:rsidR="00000001">${o.header ? '<w:headerReference w:type="default" r:id="rId4"/>' : ''}<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1701" w:bottom="1417" w:left="1701" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`)
  zip.file('word/styles.xml', `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Ttulo1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>${o.styles ?? ''}</w:styles>`)
  zip.file('word/media/image1.png', PNG)
  if (o.header) zip.file('word/header1.xml', `<w:hdr ${NS}>${o.header}</w:hdr>`)
  if (o.numbering) zip.file('word/numbering.xml', `<w:numbering xmlns:w="${W}">${o.numbering}</w:numbering>`)
  for (const [path, xml] of Object.entries(o.parts ?? {})) zip.file(path, xml)
  return zip.generateAsync({ type: 'nodebuffer' })
}
export const picture = `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="952500" cy="476250"/><wp:docPr id="1" name="Logo" descr="The logo"/><a:graphic><a:graphicData uri="${NAMESPACES.pic}"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="l.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="952500" cy="476250"/></a:xfrm></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
export const toc = '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/></w:docPartObj></w:sdtPr><w:sdtContent><w:p><w:r><w:t>Contents</w:t></w:r></w:p></w:sdtContent></w:sdt>'

import JSZip from 'jszip'
import { BUILT_IN, HYPERLINK } from '../shared/look.ts'
import { R, W } from './docx-xml.ts'

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml'
const style = (rest: string) => rest.replaceAll('NORMAL', 'Normal')

/** The file behind a document made from nothing: A4, Archivo, and the styles of the app. */
export async function blank(): Promise<Buffer> {
  const zip = new JSZip()
  // The same bytes every time.
  const put = (path: string, xml: string) => zip.file(path, HEAD + xml, { date: new Date(Date.UTC(2026, 0, 1)) })
  put('[Content_Types].xml', `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${MIME}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${MIME}.styles+xml"/><Override PartName="/word/fontTable.xml" ContentType="${MIME}.fontTable+xml"/><Override PartName="/word/settings.xml" ContentType="${MIME}.settings+xml"/></Types>`)
  put('_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`)
  put('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/fontTable" Target="fontTable.xml"/><Relationship Id="rId3" Type="${R}/settings" Target="settings.xml"/></Relationships>`)
  put('word/document.xml', `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p/><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1417" w:bottom="1417" w:left="1417" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`)
  put('word/settings.xml', `<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="708"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`)
  // On a computer without Archivo, Word takes the font named here instead.
  put('word/fontTable.xml', `<w:fonts xmlns:w="${W}"><w:font w:name="Archivo"><w:altName w:val="Arial"/><w:charset w:val="00"/><w:family w:val="swiss"/><w:pitch w:val="variable"/></w:font></w:fonts>`)
  put('word/styles.xml', style(`<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Archivo" w:hAnsi="Archivo" w:cs="Archivo"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${BUILT_IN.map(s => s.xml).join('')}${HYPERLINK}</w:styles>`))
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

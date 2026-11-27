import { createRequire } from "node:module";
import { buffer } from "node:stream/consumers";
import PDFDocument from "pdfkit";
import type { Config } from "../config/index.js";
import type { CanonicalCV } from "./schema.js";

const require = createRequire(import.meta.url);
const regular = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf");
const bold = require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf");
const bodyColor = "#202831";
const headingColor = "#23435a";

export async function renderCV(
  profile: Config["profile"],
  { headline, summary, sections }: Omit<CanonicalCV, "variants">,
): Promise<Buffer> {
  const doc = new PDFDocument({
    size: "A4",
    margin: 48,
    font: regular,
    info: {
      Title: profile.identity.name,
      CreationDate: new Date(0),
      ModDate: new Date(0),
    },
  });
  doc.registerFont("Body", regular);
  doc.registerFont("Bold", bold);

  doc
    .fillColor(bodyColor)
    .font("Bold")
    .fontSize(25)
    .text(profile.identity.name);
  if (headline) {
    doc.fillColor(headingColor).font("Body").fontSize(13).text(headline);
  }
  doc.moveDown(0.45).fillColor(bodyColor).font("Body").fontSize(10);
  const location = [
    profile.location.city,
    profile.location.region,
    profile.location.country,
  ]
    .filter(Boolean)
    .join(", ");
  doc.text(
    [profile.identity.email, profile.identity.phone, location].join("  |  "),
  );
  for (const url of Object.values(profile.links)) doc.text(url);
  if (summary) doc.moveDown(0.8).text(summary, { lineGap: 2 });

  for (const section of sections) {
    doc.font("Bold").fontSize(12);
    const headingHeight = doc.heightOfString(section.heading);
    const bottom = doc.page.height - doc.page.margins.bottom;
    if (doc.y + headingHeight + 42 > bottom) doc.addPage();
    else doc.moveDown(0.8);
    doc.fillColor(headingColor).text(section.heading);
    doc.moveDown(0.3);

    for (const entry of section.entries) {
      const detail = [entry.detail, entry.dates].filter(Boolean).join("  |  ");
      doc.font("Bold").fontSize(10.5);
      const titleHeight = doc.heightOfString(entry.title);
      if (
        doc.y +
          titleHeight +
          (detail ? 16 : 0) +
          (entry.highlights.length ? 18 : 0) >
        doc.page.height - doc.page.margins.bottom
      ) {
        doc.addPage();
      }
      doc.fillColor(bodyColor).text(entry.title);
      doc.font("Body").fontSize(10);
      if (detail) doc.text(detail);
      if (entry.highlights.length > 0) {
        doc.list(entry.highlights, {
          bulletIndent: 12,
          textIndent: 10,
          lineGap: 2,
        });
      }
      doc.moveDown(0.55);
    }
  }

  const result = buffer(doc);
  doc.end();
  return result;
}

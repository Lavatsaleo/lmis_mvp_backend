// QR label for a research sample consignment (A6, one per page). The QR holds
// {"consignment":"SC-..."}; the Anchor app scans it at every hand-over.

const PDFDocument = require("pdfkit");
const { drawQr, mmToPt } = require("./labelSheet");

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (d) => (d ? `${new Date(d).getUTCDate()} ${MONTHS[new Date(d).getUTCMonth()]} ${new Date(d).getUTCFullYear()}` : "");

const payloadFor = (code) => JSON.stringify({ consignment: code });

/** consignments: [{ code, originName, createdAt, tubes }] */
function writeConsignmentLabels(res, consignments, filename) {
  const W = mmToPt(105);
  const H = mmToPt(148);
  const doc = new PDFDocument({ size: [W, H], margin: 0, info: { Title: filename } });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${filename}"`);
  doc.pipe(res);
  consignments.forEach((c, i) => {
    if (i) doc.addPage({ size: [W, H], margin: 0 });
    const m = mmToPt(7);
    doc.rect(mmToPt(3), mmToPt(3), W - mmToPt(6), H - mmToPt(6)).lineWidth(1.2).stroke("#000000");
    doc.font("Helvetica-Bold").fontSize(15).fillColor("#000000").text("RESEARCH SAMPLES", m, mmToPt(9), { width: W - 2 * m, align: "center" });
    doc.font("Helvetica").fontSize(9).text("Consignment of sample tubes · handle with care", m, mmToPt(16), { width: W - 2 * m, align: "center" });
    const q = mmToPt(68);
    drawQr(doc, payloadFor(c.code), (W - q) / 2, mmToPt(23), q);
    doc.font("Helvetica-Bold").fontSize(19).text(c.code, m, mmToPt(94), { width: W - 2 * m, align: "center" });
    doc.font("Helvetica").fontSize(10);
    const rows = [
      ["Packed at", c.originName || ""],
      ["Packed on", day(c.createdAt)],
      ["Tubes", c.tubes === null || c.tubes === undefined ? "" : `${c.tubes} (when printed)`],
    ];
    let y = mmToPt(106);
    for (const [k, v] of rows) {
      doc.font("Helvetica-Bold").text(`${k}:`, m, y, { width: mmToPt(24) });
      doc.font("Helvetica").text(v, m + mmToPt(25), y, { width: W - 2 * m - mmToPt(25) });
      y += mmToPt(7);
    }
    doc.fontSize(8).fillColor("#333333").text("Scan this label with the Anchor app at every hand-over: base, Juba and the laboratory.", m, H - mmToPt(17), { width: W - 2 * m, align: "center" });
  });
  doc.end();
}

module.exports = { writeConsignmentLabels, payloadFor };

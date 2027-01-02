import PDFDocument from 'pdfkit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { egp, lineNet } from './money.js';
import type { Invoice } from './service.js';

const F = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'fonts');
const ARABIC = /[\u0600-\u06FF]/;
const SELLER = {
  name: process.env.SELLER_NAME || 'Your Company Name',
  tax_id: process.env.SELLER_TAX_ID || '000-000-000',
  address: process.env.SELLER_ADDRESS || 'Cairo, Egypt',
};

// The PDFKit surface this renderer uses. pdfkit ships without type declarations in this project,
// so the shape is declared here instead of reaching for `any` at every call.
interface TextOptions {
  bold?: boolean;
  width?: number;
  align?: 'left' | 'right' | 'center';
  features?: string[];
}
interface PdfDoc {
  fontSize(size: number): PdfDoc;
  fillColor(color: string): PdfDoc;
  font(name: string): PdfDoc;
  registerFont(name: string, src: string): PdfDoc;
  text(text: string, x: number, y: number, opts?: TextOptions): PdfDoc;
  heightOfString(text: string, opts?: { width?: number }): number;
  moveTo(x: number, y: number): PdfDoc;
  lineTo(x: number, y: number): PdfDoc;
  strokeColor(color: string): PdfDoc;
  stroke(): PdfDoc;
  rect(x: number, y: number, w: number, h: number): PdfDoc;
  fill(color: string): PdfDoc;
  addPage(): PdfDoc;
  save(): PdfDoc;
  restore(): PdfDoc;
  rotate(angle: number, opts?: { origin?: [number, number] }): PdfDoc;
  opacity(value: number): PdfDoc;
  end(): void;
  pipe<T>(dest: T): T;
}
type PdfCtor = new (opts: {
  size: string;
  margin: number;
  info: { Title: string };
}) => PdfDoc;

const Pdf = PDFDocument as unknown as PdfCtor;

// Pure-Arabic strings: Arabic font + 'rtla' feature (fixes letter order), right-aligned.
// Mixed Arabic/Latin on one line is not fully bidi-correct (known limitation, see README).
function put(doc: PdfDoc, text: unknown, x: number, y: number, opts: TextOptions = {}): void {
  const t = String(text ?? '');
  if (ARABIC.test(t)) {
    doc.font(opts.bold ? 'ar-bold' : 'ar');
    doc.text(t, x, y, {
      ...opts,
      features: ['rtla'],
      align: opts.align === 'left' ? 'right' : opts.align,
    });
  } else {
    doc.font(opts.bold ? 'en-bold' : 'en');
    doc.text(t, x, y, opts);
  }
}

export function renderInvoicePdf(inv: Invoice): PdfDoc {
  const doc = new Pdf({ size: 'A4', margin: 40, info: { Title: `Invoice ${inv.number}` } });
  doc.registerFont('en', `${F}/NotoSans-Regular.ttf`);
  doc.registerFont('en-bold', `${F}/NotoSans-Bold.ttf`);
  doc.registerFont('ar', `${F}/NotoSansArabic-Regular.ttf`);
  doc.registerFont('ar-bold', `${F}/NotoSansArabic-Bold.ttf`);
  const L = 40,
    R = 555,
    W = R - L;

  doc.fontSize(22).fillColor('#111');
  put(doc, 'TAX INVOICE', L, 40, { bold: true });
  doc.fontSize(10).fillColor('#444');
  put(doc, `Invoice No: ${inv.number}`, L, 70);
  put(doc, `Issue date: ${inv.issue_date}`, L, 84);
  put(doc, `Due date: ${inv.due_date}`, L, 98);
  if (inv.is_example) {
    doc.fontSize(10).fillColor('#b00020');
    put(doc, 'EXAMPLE RECORD - NOT A REAL INVOICE', L, 114, { bold: true });
  }
  doc.fillColor('#111').fontSize(10);
  put(doc, SELLER.name, 330, 40, { bold: true, width: 225, align: 'right' });
  put(doc, `Tax ID: ${SELLER.tax_id}`, 330, 54, { width: 225, align: 'right' });
  put(doc, SELLER.address, 330, 68, { width: 225, align: 'right' });

  doc.moveTo(L, 135).lineTo(R, 135).strokeColor('#999').stroke();
  doc.fontSize(9).fillColor('#666');
  put(doc, 'BILL TO', L, 145);
  doc.fontSize(11).fillColor('#111');
  put(doc, inv.customer_name, L, 158, { bold: true, width: 300 });
  doc.fontSize(10);
  put(doc, inv.customer_tax_id ? `Tax ID: ${inv.customer_tax_id}` : 'Tax ID: -', L, 174);
  if (inv.customer_address) put(doc, inv.customer_address, L, 188, { width: 300 });

  // Items table
  let y = 220;
  const cols = { desc: L, qty: 300, price: 370, net: 470 };
  doc.rect(L, y, W, 20).fill('#eeeeee');
  doc.fillColor('#111').fontSize(9);
  put(doc, 'Description', cols.desc + 4, y + 6, { bold: true });
  put(doc, 'Qty', cols.qty, y + 6, { bold: true, width: 60, align: 'right' });
  put(doc, 'Unit price', cols.price, y + 6, { bold: true, width: 85, align: 'right' });
  put(doc, 'Net (EGP)', cols.net, y + 6, { bold: true, width: 85, align: 'right' });
  y += 26;
  doc.fontSize(10);
  for (const it of inv.items ?? []) {
    if (y > 700) {
      doc.addPage();
      y = 50;
    }
    put(doc, it.description, cols.desc + 4, y, { width: 250 });
    const h = Math.max(doc.heightOfString(String(it.description), { width: 250 }), 14);
    put(doc, String(Number(it.qty)), cols.qty, y, { width: 60, align: 'right' });
    put(doc, egp(it.unit_price_cents), cols.price, y, { width: 85, align: 'right' });
    put(doc, egp(lineNet(it.qty, it.unit_price_cents)), cols.net, y, { width: 85, align: 'right' });
    y += h + 6;
    doc.moveTo(L, y - 2).lineTo(R, y - 2).strokeColor('#dddddd').stroke();
  }

  // Totals
  y += 10;
  if (y > 650) {
    doc.addPage();
    y = 50;
  }
  const row = (label: string, val: string, bold = false): void => {
    put(doc, label, 330, y, { width: 130, align: 'right', bold });
    put(doc, val, 470, y, { width: 85, align: 'right', bold });
    y += 16;
  };
  row('Subtotal', egp(inv.subtotal_cents));
  row(`VAT ${inv.vat_rate_percent}%`, egp(inv.vat_cents));
  row('Total (EGP)', egp(inv.total_cents), true);
  if (inv.payments && inv.payments.length) {
    y += 6;
    doc.fontSize(9).fillColor('#666');
    put(doc, 'PAYMENTS RECEIVED', L, y);
    y += 14;
    doc.fontSize(10).fillColor('#111');
    for (const p of inv.payments) {
      put(doc, `${p.paid_date}  ${p.method}${p.reference ? ' (' + p.reference + ')' : ''}`, L, y, {
        width: 300,
      });
      put(doc, egp(p.amount_cents), 470, y, { width: 85, align: 'right' });
      y += 15;
    }
    y += 4;
    row('Paid', egp(inv.paid_cents));
    row('Balance due (EGP)', egp(inv.balance_cents), true);
  }
  if (inv.notes) {
    y += 14;
    doc.fontSize(9).fillColor('#444');
    put(doc, `Notes: ${inv.notes}`, L, y, { width: W });
  }
  if (inv.status === 'void') {
    doc.save().rotate(-30, { origin: [300, 400] }).fontSize(90).fillColor('#cc0000').opacity(0.25);
    put(doc, 'VOID', 150, 350, { bold: true });
    doc.restore();
  }
  doc.end();
  return doc;
}

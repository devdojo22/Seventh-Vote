import { pdf } from '@react-pdf/renderer';
import { downloadBlob } from '@/lib/download';
import { registerPdfFonts } from './pdf-fonts';
import { SessionReportPdf } from './SessionReportPdf';
import { reportFileName, type SessionReport } from './session-report';

export function renderSessionReport(report: SessionReport): Promise<Blob> {
  registerPdfFonts();
  return pdf(<SessionReportPdf report={report} />).toBlob();
}

export async function downloadSessionReport(report: SessionReport): Promise<void> {
  downloadBlob(reportFileName(report), await renderSessionReport(report));
}

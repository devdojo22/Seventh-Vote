import { pdf } from '@react-pdf/renderer';
import { registerPdfFonts } from '@/features/session/report/pdf-fonts';
import { downloadBlob } from '@/lib/download';
import { PrepReportPdf } from './PrepReportPdf';
import { prepReportFileName, type PrepReport } from './prep-report';

export function renderPrepReport(report: PrepReport): Promise<Blob> {
  registerPdfFonts();
  return pdf(<PrepReportPdf report={report} />).toBlob();
}

export async function downloadPrepReport(report: PrepReport): Promise<void> {
  downloadBlob(prepReportFileName(report), await renderPrepReport(report));
}

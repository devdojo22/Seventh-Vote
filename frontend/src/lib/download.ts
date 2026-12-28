export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

export function reportFileName(report: { title: string; generatedAt: Date }): string {
  const slug = report.title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  const day = [
    report.generatedAt.getFullYear(),
    String(report.generatedAt.getMonth() + 1).padStart(2, '0'),
    String(report.generatedAt.getDate()).padStart(2, '0'),
  ].join('-');
  return `seventh-vote-${slug || 'session'}-${day}.pdf`;
}

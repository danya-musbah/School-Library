const PDF_HEADER = "%PDF-";
const PDF_END_MARKER = "%%EOF";

export async function validatePDFBlob(blob) {
  if (!(blob instanceof Blob) || blob.size < PDF_HEADER.length + PDF_END_MARKER.length) {
    throw new Error("The response is empty or too small to be a PDF.");
  }

  const header = await blob.slice(0, Math.min(blob.size, 1024)).text();
  const trailer = await blob.slice(Math.max(0, blob.size - 2048)).text();
  if (!header.includes(PDF_HEADER) || !trailer.includes(PDF_END_MARKER)) {
    throw new Error("The response does not contain a complete, valid PDF file.");
  }

  return blob;
}

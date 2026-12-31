const PDF_HEADER = "%PDF-";
const PDF_END_MARKER = "%%EOF";

export function blobToArrayBuffer(blob) {
  if (!(blob instanceof Blob)) {
    return Promise.reject(new Error("A Blob is required."));
  }
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer();
  }
  return new Promise((resolve, reject) => {
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error || new Error("Could not read the PDF Blob."));
    reader.readAsArrayBuffer(blob);
  });
}

export async function blobToUint8Array(blob) {
  return new Uint8Array(await blobToArrayBuffer(blob));
}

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

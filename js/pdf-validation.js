const PDF_HEADER = "%PDF-";
const PDF_END_MARKER = "%%EOF";

export function blobToArrayBuffer(blob) {
  if (!(blob instanceof Blob)) {
    return Promise.reject(new Error("A Blob is required."));
  }
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer().catch(() => readBlobAs(blob,"readAsArrayBuffer"));
  }
  return readBlobAs(blob,"readAsArrayBuffer");
}

function readBlobAs(blob, method) {
  return new Promise((resolve, reject) => {
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error || new Error("Could not read the PDF Blob."));
    reader[method](blob);
  });
}

export async function blobToUint8Array(blob) {
  return new Uint8Array(await blobToArrayBuffer(blob));
}

export async function blobToText(blob) {
  if (typeof blob.text === "function") {
    try {
      return await blob.text();
    } catch {
      return readBlobAs(blob,"readAsText");
    }
  }
  return readBlobAs(blob,"readAsText");
}

export async function validatePDFBlob(blob) {
  if (!(blob instanceof Blob) || blob.size < PDF_HEADER.length + PDF_END_MARKER.length) {
    throw new Error("The response is empty or too small to be a PDF.");
  }

  const header = await blobToText(blob.slice(0, Math.min(blob.size, 1024)));
  const trailer = await blobToText(blob.slice(Math.max(0, blob.size - 2048)));
  if (!header.includes(PDF_HEADER) || !trailer.includes(PDF_END_MARKER)) {
    throw new Error("The response does not contain a complete, valid PDF file.");
  }

  return blob;
}

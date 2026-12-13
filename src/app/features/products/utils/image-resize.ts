export interface PreparedImagePayload {
  imageBase64: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  previewDataUrl: string;
}

const MAX_IMAGE_DIMENSION = 1600;
const JPEG_QUALITY = 0.85;
const MAX_RAW_FILE_BYTES = 15 * 1024 * 1024; // 15 MB antes de comprimir

/**
 * Redimensiona y comprime una foto en el navegador antes de enviarla al backend,
 * reduciendo fotos pesadas de celular (5–12 MB) a ~200–500 KB legibles para visión IA.
 */
export async function prepareImageForExtraction(file: File): Promise<PreparedImagePayload> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona una imagen válida (JPG, PNG o WebP).');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('La imagen supera los 15 MB.');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImage(objectUrl);
    const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No se pudo procesar la imagen en este navegador.');

    // Fondo blanco para PNG/WebP transparentes al convertir a JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const previewDataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
    const base64 = previewDataUrl.split(',')[1] ?? '';
    if (!base64) throw new Error('No se pudo leer la imagen.');

    return {
      imageBase64: base64,
      mimeType: 'image/jpeg',
      previewDataUrl,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo abrir la imagen seleccionada.'));
    img.src = src;
  });
}

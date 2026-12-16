const tool = "jpg-to-pdf";
const get = id => document.getElementById(id);
const form = get('form');
const status = get('status');
const results = get('results');
const files = get('files');
const queue = get('queue');
let selected = [];
const urls = [];

function renderQueue() {
  queue.replaceChildren();
  selected.forEach((file, index) => {
    const row = document.createElement('li');
    row.className = 'file-row';
    const name = document.createElement('span');
    name.textContent = file.name;
    row.append(name);
    for (const [label, delta] of [['Up', -1], ['Down', 1], ['Remove', 0]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.setAttribute('aria-label', label + ' ' + file.name);
      button.disabled = delta !== 0 && !selected[index + delta];
      button.addEventListener('click', () => {
        if (delta === 0) selected.splice(index, 1);
        else [selected[index], selected[index + delta]] = [selected[index + delta], selected[index]];
        renderQueue();
      });
      row.append(button);
    }
    queue.append(row);
  });
}

files?.addEventListener('change', () => {
  if (files.files.length) {
    selected = files.multiple ? [...selected, ...files.files] : [...files.files];
    renderQueue();
    status.textContent = '';
  }
  files.value = '';
});

function addResult(blob, name, detail = '') {
  const url = URL.createObjectURL(blob);
  urls.push(url);
  const card = document.createElement('article');
  card.className = 'result';
  if (blob.type.startsWith('image/')) {
    const image = document.createElement('img');
    image.src = url;
    image.alt = 'Preview of ' + name;
    card.append(image);
  }
  const link = document.createElement('a');
  link.className = 'download';
  link.href = url;
  link.download = name;
  link.textContent = 'Download ' + name;
  card.append(link);
  if (detail) {
    const caption = document.createElement('p');
    caption.textContent = detail;
    card.append(caption);
  }
  results.append(card);
}

function canvasFor(image, width, height, type) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Your browser could not allocate an image canvas.');
  if (type === 'image/jpeg') {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
  }
  context.drawImage(image, 0, 0, width, height);
  return canvas;
}

function encode(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob?.type === type) resolve(blob);
      else reject(new Error('Your browser could not export ' + type + '.'));
    }, type, quality);
  });
}

async function compress(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const type = get('format').value;
    const target = Number(get('target').value) * 1024;
    const requestedWidth = Number(get('width').value);
    const requestedHeight = Number(get('height').value);
    let width = requestedWidth || (requestedHeight ? Math.round(bitmap.width * requestedHeight / bitmap.height) : bitmap.width);
    let height = requestedHeight || (requestedWidth ? Math.round(bitmap.height * requestedWidth / bitmap.width) : bitmap.height);
    width = Math.max(1, width);
    height = Math.max(1, height);
    const fixed = requestedWidth || requestedHeight;
    if (width * height > 40_000_000) throw new Error('Choose smaller dimensions for ' + file.name + '.');

    let blob;
    for (let step = 0; step < 16; step++) {
      const canvas = canvasFor(bitmap, width, height, type);
      blob = await encode(canvas, type, .92);
      if (!target || blob.size <= target) break;
      if (type !== 'image/png') {
        const lowest = await encode(canvas, type, .05);
        if (lowest.size <= target) {
          let low = .05;
          let high = .92;
          blob = lowest;
          for (let attempt = 0; attempt < 8; attempt++) {
            const mid = (low + high) / 2;
            const candidate = await encode(canvas, type, mid);
            if (candidate.size <= target) {
              low = mid;
              blob = candidate;
            } else high = mid;
          }
          break;
        }
        blob = lowest;
      }
      if (fixed || step === 15) break;
      width = Math.max(1, Math.floor(width * .8));
      height = Math.max(1, Math.floor(height * .8));
    }
    const suffix = type === 'image/jpeg' ? 'jpg' : type.split('/')[1];
    const limit = target && blob.size > target ? ' · Above size limit. Try smaller dimensions or a different format.' : '';
    addResult(blob, stem(file.name) + '-processed.' + suffix,
      kb(file.size) + ' to ' + kb(blob.size) + ' · ' + width + ' × ' + height + ' px' + limit);
  } finally {
    bitmap.close();
  }
}

async function makePdf(input) {
  const { PDFDocument } = await import('pdf-lib');
  const output = await PDFDocument.create();
  for (const file of input) {
    status.textContent = 'Processing ' + file.name + '…';
    try {
      const bitmap = await createImageBitmap(file);
      try {
        const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height));
        const canvas = canvasFor(bitmap, Math.max(1, Math.round(bitmap.width * scale)),
          Math.max(1, Math.round(bitmap.height * scale)), 'image/jpeg');
        const jpeg = await encode(canvas, 'image/jpeg', .95);
        const image = await output.embedJpg(await jpeg.arrayBuffer());
        const pageSize = image.width > image.height ? [841.89, 595.28] : [595.28, 841.89];
        const page = output.addPage(pageSize);
        const fit = Math.min((page.getWidth() - 48) / image.width, (page.getHeight() - 48) / image.height);
        const width = image.width * fit;
        const height = image.height * fit;
        page.drawImage(image, { width, height, x: (page.getWidth() - width) / 2, y: (page.getHeight() - height) / 2 });
      } finally {
        bitmap.close();
      }
    } catch {
      throw new Error('Could not read ' + file.name + '. Check that the file opens and is unlocked.');
    }
  }
  addResult(new Blob([await output.save()], { type: 'application/pdf' }), 'images.pdf',
    output.getPageCount() + ' pages');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const input = [...selected];
  if (tool !== 'qr-code-generator' && input.length < (tool === 'pdf-merger' ? 2 : 1)) {
    status.textContent = tool === 'pdf-merger' ? 'Add at least two PDFs.' : 'Choose an image first.';
    return;
  }
  const controls = [...form.querySelectorAll('button, input, select, textarea')].filter(element => !element.disabled);
  for (const control of controls) control.disabled = true;
  results.replaceChildren();
  for (const url of urls.splice(0)) URL.revokeObjectURL(url);
  status.textContent = 'Processing…';
  try {
    await makePdf(input);
    status.textContent = 'Ready to download.';
  } catch (error) {
    status.textContent = error.message || 'Processing failed. Try a smaller file.';
  } finally {
    for (const control of controls) control.disabled = false;
    if (queue) renderQueue();
  }
});

// Marca do aparelho para o teste grátis da lan house (um por conta, um por IP e um por aparelho: lanhouse.js teste).
// Em 2026-12-01 a mesma pessoa pegou dois testes (luciacaminos e jasonduval): o mesmo PC e o mesmo Opera, só com
// outro IP (a VPN do Opera) e outra conta. Agora o join leva:
//   ap: um número sorteado e guardado neste navegador (localStorage e cookie de 2 anos): outra conta no mesmo
//       navegador é o mesmo aparelho, com ou sem VPN;
//   pc: só no computador, um resumo da máquina (placa de vídeo, núcleos, memória, tela, fuso e o desenho do canvas,
//       que muda com a placa, o driver e as fontes): pega a aba anônima e o outro navegador do mesmo PC. No celular
//       não vai: aparelhos do mesmo modelo dariam o mesmo resumo e uma pessoa barraria a outra.
//   cel: só no celular, o resumo do modelo (placa, tela, densidade, núcleos, memória). Sozinho juntaria todo mundo
//       com o mesmo modelo; o servidor junta com a faixa do IP (server.js marcasDe): o mesmo modelo na mesma faixa
//       da operadora (o arthurfernando testou de novo em 01/12 do mesmo Samsung A15, de 177.137.24.225 e .240).
//       Os mesmos campos do relatório (jogo-diag.js ambiente): scripts/marcas-testes-antigos.js refaz o resumo.
const CHAVE = 'lan-aparelho';

export function resumo(txt) {
  // cyrb53: 53 bits bastam para separar máquinas, e é síncrono
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < txt.length; i++) {
    const c = txt.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

function idGuardado() {
  let id = null;
  try { id = localStorage.getItem(CHAVE); } catch { /* sem armazenamento */ }
  if (!id) id = (document.cookie.match(/(?:^|;\s*)lan-aparelho=([a-z0-9]{8,40})/) || [])[1] || null;
  if (!id || !/^[a-z0-9]{8,40}$/.test(id)) {
    const n = new Uint32Array(4);
    crypto.getRandomValues(n);
    id = [...n].map((x) => x.toString(36)).join('').slice(0, 24);
  }
  try { localStorage.setItem(CHAVE, id); } catch { /* sem armazenamento */ }
  document.cookie = `lan-aparelho=${id}; max-age=${2 * 365 * 86400}; path=/; samesite=lax`;
  return id;
}

const ehCelular = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
  || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));

function resumoDoPc() {
  if (ehCelular()) return null;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const gpu = String((ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER)) || '');
    const cv = document.createElement('canvas');
    cv.width = 240;
    cv.height = 60;
    const c = cv.getContext('2d');
    c.textBaseline = 'top';
    c.font = '16px Arial, sans-serif';
    c.fillStyle = '#f60';
    c.fillRect(100, 1, 62, 20);
    c.fillStyle = '#069';
    c.fillText('Lan house ✓ çãé 0123', 2, 15);
    c.fillStyle = 'rgba(102, 204, 0, 0.7)';
    c.font = '18px Georgia, serif';
    c.fillText('Lan house ✓ çãé 0123', 4, 30);
    const desenho = cv.toDataURL();
    // sem placa nem desenho (navegador que esconde tudo): não marca, para não juntar PCs diferentes
    if (!gpu && desenho.length < 200) return null;
    const tela = `${Math.max(screen.width, screen.height)}x${Math.min(screen.width, screen.height)}`;
    const fuso = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    return resumo([gpu, navigator.hardwareConcurrency || 0, navigator.deviceMemory || 0, tela, fuso, navigator.platform || '', resumo(desenho)].join('|'));
  } catch {
    return null;
  }
}

// o resumo do modelo do celular: os campos do relatório, tela deitada ou em pé dá no mesmo
export function resumoDoCelular({ gpu, largura, altura, dpr, nucleos, memoria }) {
  return resumo(['cel', gpu || '', `${Math.max(largura, altura)}x${Math.min(largura, altura)}`, Number(dpr || 1).toFixed(2), nucleos || 0, memoria || 0].join('|'));
}
function celular() {
  if (!ehCelular()) return null;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const gpu = String((ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl?.getParameter(gl.RENDERER)) || '');
    return resumoDoCelular({ gpu, largura: screen.width, altura: screen.height, dpr: devicePixelRatio, nucleos: navigator.hardwareConcurrency, memoria: navigator.deviceMemory });
  } catch {
    return null;
  }
}

let marca = null;
export function marcaAparelho() {
  if (!marca) {
    let ap = null;
    try { ap = idGuardado(); } catch { /* sem cookie nem armazenamento */ }
    marca = { ap, pc: resumoDoPc(), cel: celular() };
  }
  return marca;
}

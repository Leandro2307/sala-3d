// O navegador de dentro do Instagram (e do Facebook, TikTok, Threads): o anúncio leva para lá. Em 2026-12-04 os 4
// testes grátis da noite (Augusto, Darci, wevertonmikael, murilo; Android) vieram por ele e travaram de 133 a 250
// vezes por minuto, muito "a página ou a tela demorou". Ao abrir a página dentro dele: no Android, tenta abrir no
// Chrome sozinho (uma vez por sessão) e mostra o botão "Abrir no Chrome" (intent://, que o Instagram deixa passar
// no toque); no iPhone, que não tem jeito garantido, um botão que tenta o Safari (x-safari-https, iOS 17+) e a
// instrução do "⋯ → Abrir no navegador externo". "Continuar aqui mesmo" fecha. O endereço vai inteiro (o ?ig= junto).
const UA = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
export const appDeDentro = /Instagram/i.test(UA) ? 'Instagram'
  : /FBAN|FBAV|FB_IAB|FBIOS/i.test(UA) ? 'Facebook'
    : /musical_ly|BytedanceWebview|TikTok/i.test(UA) ? 'TikTok'
      : /Barcelona/i.test(UA) ? 'Threads' : null;
const android = /Android/i.test(UA);
const iphone = /iPhone|iPad|iPod/i.test(UA);
const CHAVE = 'sala3d-externo-tentou';

function linkChrome() {
  const volta = new URL(location.href);
  volta.searchParams.set('externo', '0'); // sem o Chrome: a volta pelo fallback não tenta de novo
  return `intent://${location.host}${location.pathname}${location.search}${location.hash}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(volta.href)};end`;
}
const linkSafari = () => `x-safari-${location.href}`;

function mostrar() {
  if (document.getElementById('externo-aviso')) return;
  const el = document.createElement('div');
  el.id = 'externo-aviso';
  el.setAttribute('role', 'dialog');
  el.style.cssText = 'position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(8,6,18,.94);color:#fff;font:16px/1.45 system-ui,-apple-system,sans-serif;text-align:center';
  const botao = 'display:block;width:100%;box-sizing:border-box;margin:14px 0 0;padding:15px 18px;border:0;border-radius:12px;font:700 17px system-ui,sans-serif;text-decoration:none;cursor:pointer';
  el.innerHTML = `<div style="max-width:380px;width:100%">
    <div style="font-size:42px;line-height:1">🎮</div>
    <h2 style="margin:10px 0 8px;font-size:21px">Abra no ${android ? 'Chrome' : 'Safari'} para jogar sem travar</h2>
    <p style="margin:0;opacity:.85">Você está no navegador de dentro do ${appDeDentro}. Nele o jogo trava muito mais.</p>
    ${android ? `<a id="externo-abrir" href="#" style="${botao};background:linear-gradient(90deg,#ff3d8b,#ff8a3d);color:#fff">Abrir no Chrome</a>`
      : `<a id="externo-abrir" href="#" style="${botao};background:linear-gradient(90deg,#ff3d8b,#ff8a3d);color:#fff">Abrir no Safari</a>
    <p style="margin:14px 0 0;opacity:.85;font-size:15px">Não abriu? Toque em <b>⋯</b> no canto de cima e depois em <b>Abrir no navegador externo</b>.</p>`}
    <button id="externo-ficar" type="button" style="${botao};background:transparent;color:#fff;opacity:.7;font-weight:500;font-size:15px">Continuar aqui mesmo</button>
  </div>`;
  document.body.appendChild(el);
  el.querySelector('#externo-abrir').href = android ? linkChrome() : linkSafari(); // pela propriedade: o endereço não passa pelo HTML
  el.querySelector('#externo-ficar').addEventListener('click', () => el.remove());
}

export function sairDoAppDeDentro() {
  if (!appDeDentro || !(android || iphone)) return false;
  if (new URLSearchParams(location.search).get('externo') === '0') return false; // ?externo=0: fica (e a volta sem o Chrome)
  const pronto = () => {
    mostrar();
    // no Android, tenta sozinho uma vez: se o Instagram deixar, o Chrome já abre; se não, o botão está na tela
    let tentou = false;
    try { tentou = sessionStorage.getItem(CHAVE) === '1'; sessionStorage.setItem(CHAVE, '1'); } catch { /* sem armazenamento */ }
    if (android && !tentou) setTimeout(() => { location.href = linkChrome(); }, 300);
  };
  if (document.body) pronto();
  else addEventListener('DOMContentLoaded', pronto, { once: true });
  return true;
}

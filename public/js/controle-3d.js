// O DualSense em 3D do painel "Teclas do controle" (mapa-teclas.js), no lugar do desenho chapado
// (pedido do usuário em 2026-12-03: "controle real ... em 3d, igual o do Astro Bot ... na hora que
// apertar o L2 o controle se move pra frente pra mostrar o gatilho apertando").
//
// O modelo é o "Playstation 5 Dualsense" de AHarmlessPotato (Sketchfab, CC BY 4.0), remontado por
// scripts/montar-dualsense.js com cada peça num nó com o nome da ação (b0…b16, tp, stickL/R…) e as
// texturas reduzidas. Cada peça afunda, gira ou inclina quando a ação dela acende no painel.
//
// Os rótulos são HTML (com data-acao, data-rot e data-eixos, como no desenho antigo): o painel acende,
// escreve as teclas e escolhe por eles como antes. Este módulo só lê as classes deles a cada quadro
// (mt-on: apertado; mt-sob / mt-escolhida: em destaque) e liga cada rótulo à peça por uma linha.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const URL_MODELO = '/models/dualsense.glb';

// [ação, glifo, x %, y %, lado do rótulo (de onde sai a linha: d à direita, e à esquerda, b embaixo,
// c em cima)]. Os da esquerda encostam na borda esquerda (x é a borda), os da direita na direita.
const ROTULOS = [
  ['b6', 'L2', 2, 7, 'd'], ['b4', 'L1', 2, 17, 'd'],
  ['b7', 'R2', 98, 7, 'e'], ['b5', 'R1', 98, 17, 'e'],
  ['b8', 'Create', 28, 13, 'b'], ['tp', 'Touchpad', 50, 5, 'b'], ['b9', 'Options', 72, 13, 'b'],
  ['b12', '↑', 2, 33, 'd'], ['b14', '←', 2, 43, 'd'], ['b15', '→', 2, 53, 'd'], ['b13', '↓', 2, 63, 'd'],
  ['b3', '△', 98, 33, 'e'], ['b2', '□', 98, 43, 'e'], ['b1', '○', 98, 53, 'e'], ['b0', '✕', 98, 63, 'e'],
  ['b10', 'L3', 22, 91, 'c'], ['b16', 'PS', 50, 93, 'c'], ['b11', 'R3', 78, 91, 'c'],
];
// a peça de cada ação (as dos analógicos são o próprio analógico)
const PECA = { b10: 'stickL', b11: 'stickR' };
const ACAO_DA_PECA = { stickL: 'b10', stickR: 'b11', aroL: 'b10', aroR: 'b11' };
// ações sem rótulo próprio que mexem no modelo (o painel acende marcadores escondidos)
const MARCADORES = ['lx-', 'lx+', 'ly-', 'ly+', 'rx-', 'rx+', 'ry-', 'ry+', 'giro'];
const GATILHOS = ['b4', 'b5', 'b6', 'b7'];

const ROSA = new THREE.Color('#ff3d8b');
const LARANJA = new THREE.Color('#ffb86b');

// um renderizador e um modelo só para a página inteira (o painel abre e fecha várias vezes)
let modeloPromessa = null;
function carregarModelo() {
  modeloPromessa ??= new GLTFLoader().loadAsync(URL_MODELO).then((g) => g.scene);
  modeloPromessa.catch(() => { modeloPromessa = null; });
  return modeloPromessa;
}
let tudo = null; // { renderer, cena, camera, raiz, inclina, pecas }

function montarCena(modelo) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'low-power' });
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const cena = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  cena.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  cena.environmentIntensity = 0.75;
  const sol = new THREE.DirectionalLight(0xffffff, 1.6);
  sol.position.set(1.5, 3, 4);
  const contra = new THREE.DirectionalLight(0xff7ab0, 1.4); // a luz rosa da página, por trás
  contra.position.set(-3, 2, -3);
  const lilas = new THREE.DirectionalLight(0x9b7bff, 0.9);
  lilas.position.set(3, -1, -2);
  cena.add(sol, contra, lilas, new THREE.AmbientLight(0xffffff, 0.25));
  const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 50);
  camera.position.set(0, 0.35, 6);
  camera.lookAt(0, 0, 0);

  // o modelo: centro da caixa na origem; "inclina" é o nó que gira para mostrar os gatilhos
  const caixa = new THREE.Box3().setFromObject(modelo);
  const centro = caixa.getCenter(new THREE.Vector3());
  modelo.position.sub(centro);
  const inclina = new THREE.Group();
  inclina.add(modelo);
  const raiz = new THREE.Group();
  raiz.add(inclina);
  cena.add(raiz);

  // cada peça: um grupo com o pivô no lugar certo (o gatilho gira na dobra de cima, o analógico na
  // base, os botões afundam), os materiais próprios (para acender) e o ponto onde chega a linha do rótulo
  const pecas = {};
  const pai = modelo.getObjectByName('DualSense') || modelo;
  for (const no of [...pai.children]) {
    if (!no.isMesh || no.name === 'corpo') continue;
    no.geometry.computeBoundingBox();
    const bb = no.geometry.boundingBox;
    const c = bb.getCenter(new THREE.Vector3());
    let pivo = c.clone();
    if (/^b[67]$/.test(no.name)) pivo = new THREE.Vector3(c.x, bb.max.y - 0.03, bb.max.z - 0.02);
    else if (/^stick/.test(no.name)) pivo = new THREE.Vector3(c.x, c.y, bb.min.z);
    const g = new THREE.Group();
    g.position.copy(pivo);
    g.userData.y0 = pivo.y;
    g.userData.z0 = pivo.z;
    pai.add(g);
    g.add(no);
    no.position.sub(pivo);
    no.material = no.material.clone();
    const mats = [{ m: no.material, cor: no.material.color.clone(), emissiva: no.material.emissive.clone() }];
    const ponto = /^b[4-7]$/.test(no.name) ? c.clone() : new THREE.Vector3(c.x, c.y, bb.max.z);
    pecas[no.name] = { g, mats, ponto: ponto.sub(pivo), aceso: 0, fundo: 0, rx: 0, ry: 0 };
  }
  return { renderer, cena, camera, raiz, inclina, modelo, pecas };
}

export class Controle3D {
  // box: o .mt-3d do painel. onSobre(id|null) e onClicar(id): passar o mouse e clicar numa peça.
  constructor(box, { onSobre, onClicar } = {}) {
    this.box = box;
    this.onSobre = onSobre;
    this.onClicar = onClicar;
    this.vivo = true;
    box.innerHTML = `<div class="mt-3d-palco"><div class="mt-3d-carrega">Carregando o controle…</div></div>
      <svg class="mt-3d-linhas" aria-hidden="true"></svg>
      <div class="mt-3d-rotulos">${ROTULOS.map(([id, glifo, x, y, lado]) => `
        <button type="button" class="mt-p mt-r3d mt-r3d-${lado}" data-acao="${id}" style="${lado === 'e' ? `right:${100 - x}%` : `left:${x}%`};top:${y}%">
          <b class="mt-r3d-g mt-cor-${id}">${glifo}</b><span class="mt-r3d-k" data-rot="${id}"></span>${id === 'b10' || id === 'b11' ? `<small data-eixos="${id === 'b10' ? 'l' : 'r'}"></small>` : ''}
        </button>`).join('')}
        ${MARCADORES.map((id) => `<i class="mt-p" data-acao="${id}" hidden></i>`).join('')}
      </div>`;
    this.palco = box.querySelector('.mt-3d-palco');
    this.linhas = box.querySelector('.mt-3d-linhas');
    this.rotulos = ROTULOS.map(([id, , , , lado]) => ({ id, lado, el: box.querySelector(`.mt-r3d[data-acao="${id}"]`) }));
    this.marca = {};
    for (const el of box.querySelectorAll('.mt-p[data-acao]')) this.marca[el.dataset.acao] = el;
    this.linhas.innerHTML = this.rotulos.map(() => '<path/><circle r="3"/>').join('');
    this.caminhos = [...this.linhas.querySelectorAll('path')];
    this.pontos = [...this.linhas.querySelectorAll('circle')];
    this.giro = { x: 0, y: 0, vx: 0, vy: 0 }; // arrastar com o mouse
    this.tilt = 0;
    this.lado = 0;
    this.t0 = performance.now();
    this.pronto = carregarModelo().then((modelo) => {
      if (!this.vivo) return;
      tudo ??= montarCena(modelo);
      this.palco.replaceChildren(tudo.renderer.domElement);
      this.ligarMouse(tudo.renderer.domElement);
      this.ro = new ResizeObserver(() => this.medir());
      this.ro.observe(this.box);
      this.medir();
      this.quadro = requestAnimationFrame((t) => this.andar(t));
    });
  }

  // o mouse no teste (com o ponteiro preso): o analógico direito inclina para onde ele anda
  mexerMouse(dx, dy) {
    const o = (this.olhar ??= { x: 0, y: 0 });
    o.x = THREE.MathUtils.clamp(o.x + dx * 0.04, -1, 1);
    o.y = THREE.MathUtils.clamp(o.y + dy * 0.04, -1, 1);
  }

  destruir() {
    this.vivo = false;
    cancelAnimationFrame(this.quadro);
    this.ro?.disconnect();
    this.tirarMouse?.();
    if (tudo) for (const p of Object.values(tudo.pecas)) Object.assign(p, { aceso: 0, fundo: 0, rx: 0, ry: 0 });
  }

  medir() {
    if (!tudo) return;
    const w = this.box.clientWidth;
    const h = this.box.clientHeight;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    tudo.renderer.setSize(w, h, false);
    tudo.camera.aspect = w / h;
    // o controle (2 de largura, ~1,3 de altura) ocupa o meio, longe dos rótulos dos lados
    const largura = 2.0 / 0.66;
    const altura = 1.45 / 0.7;
    const dist = Math.max(altura, largura / tudo.camera.aspect) / 2 / Math.tan(THREE.MathUtils.degToRad(tudo.camera.fov / 2));
    tudo.camera.position.set(0, 0.25, dist);
    tudo.camera.lookAt(0, 0.02, 0);
    tudo.camera.updateProjectionMatrix();
    this.linhas.setAttribute('viewBox', `0 0 ${w} ${h}`);
    const caixa = this.box.getBoundingClientRect();
    for (const r of this.rotulos) {
      const b = r.el.getBoundingClientRect();
      const x = b.left - caixa.left;
      const y = b.top - caixa.top;
      // de onde sai a linha: a ponta do rótulo do lado do controle
      r.sai = r.lado === 'd' ? [x + b.width, y + b.height / 2] : r.lado === 'e' ? [x, y + b.height / 2]
        : r.lado === 'b' ? [x + b.width / 2, y + b.height] : [x + b.width / 2, y];
    }
  }

  ligarMouse(canvas) {
    const ray = new THREE.Raycaster();
    const v = new THREE.Vector2();
    const qual = (e) => {
      const b = canvas.getBoundingClientRect();
      v.set(((e.clientX - b.left) / b.width) * 2 - 1, -((e.clientY - b.top) / b.height) * 2 + 1);
      ray.setFromCamera(v, tudo.camera);
      const hit = ray.intersectObject(tudo.modelo, true)[0]; // o mais perto (a carcaça na frente tampa)
      const nome = hit?.object.name;
      if (!nome || nome === 'corpo') return null;
      return ACAO_DA_PECA[nome] || (/^(b\d+|tp)$/.test(nome) ? nome : null);
    };
    let arrasto = null;
    let sobre = null;
    const desce = (e) => {
      if (e.button !== 0) return;
      arrasto = { x: e.clientX, y: e.clientY, andou: 0 };
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e) => {
      if (arrasto) {
        const dx = e.clientX - arrasto.x;
        const dy = e.clientY - arrasto.y;
        arrasto.andou += Math.abs(dx) + Math.abs(dy);
        arrasto.x = e.clientX;
        arrasto.y = e.clientY;
        this.giro.y = THREE.MathUtils.clamp(this.giro.y + dx * 0.008, -1.2, 1.2);
        this.giro.x = THREE.MathUtils.clamp(this.giro.x + dy * 0.008, -0.6, 1.3);
        if (arrasto.andou > 6) return;
      }
      const id = qual(e);
      if (id !== sobre) {
        sobre = id;
        canvas.style.cursor = id ? 'pointer' : 'grab';
        this.onSobre?.(id);
      }
    };
    const sobe = (e) => {
      if (!arrasto) return;
      const clique = arrasto.andou <= 6;
      arrasto = null;
      if (clique) {
        const id = qual(e);
        if (id) this.onClicar?.(id);
      }
    };
    const sai = () => {
      if (sobre) this.onSobre?.(null);
      sobre = null;
    };
    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', desce);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', sobe);
    canvas.addEventListener('pointerleave', sai);
    this.tirarMouse = () => {
      canvas.removeEventListener('pointerdown', desce);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', sobe);
      canvas.removeEventListener('pointerleave', sai);
    };
    this.arrastando = () => !!arrasto;
  }

  // a cada quadro: lê as classes dos rótulos, mexe nas peças e redesenha as linhas
  andar(agora) {
    if (!this.vivo) return;
    this.quadro = requestAnimationFrame((t) => this.andar(t));
    if (!this.w || !this.box.isConnected) return;
    const dt = Math.min(0.05, (agora - (this.ultimo ?? agora)) / 1000);
    this.ultimo = agora;
    const tem = (id, cls) => this.marca[id]?.classList.contains(cls);
    const on = (id) => tem(id, 'mt-on');
    const real = (id) => on(id) || tem(id, 'mt-escolhida') || tem(id, 'mt-sob');
    const seg = (k) => 1 - Math.exp(-k * dt); // aproximação suave, independente do fps
    const { pecas } = tudo;
    if (this.olhar) { // o mouse parou: o analógico volta
      this.olhar.x *= 1 - seg(9);
      this.olhar.y *= 1 - seg(9);
    }

    // gatilhos e ombros: o controle vem para a frente (o topo na nossa direção) e vira para o lado
    const ombros = GATILHOS.filter(real);
    const alvoTilt = ombros.length ? 1.05 : 0;
    const alvoLado = ombros.length ? (ombros.every((id) => id === 'b4' || id === 'b6') ? 0.35 : ombros.every((id) => id === 'b5' || id === 'b7') ? -0.35 : 0) : 0;
    this.tilt += (alvoTilt - this.tilt) * seg(7);
    this.lado += (alvoLado - this.lado) * seg(7);
    if (!this.arrastando?.()) {
      this.giro.x *= 1 - seg(2.5);
      this.giro.y *= 1 - seg(2.5);
    }
    const t = (agora - this.t0) / 1000;
    const balanco = ombros.length ? 0 : 1;
    const giroSensor = on('giro') ? Math.sin(t * 9) * 0.18 : 0;
    tudo.inclina.rotation.set(
      this.tilt + this.giro.x + Math.sin(t * 0.9) * 0.025 * balanco,
      this.lado + this.giro.y + Math.sin(t * 0.6) * 0.06 * balanco,
      giroSensor + Math.sin(t * 0.7) * 0.012 * balanco,
    );
    tudo.inclina.position.y = Math.sin(t * 1.3) * 0.015 * balanco - this.tilt * 0.12;

    for (const [nome, p] of Object.entries(pecas)) {
      const id = ACAO_DA_PECA[nome] || nome;
      const apertado = on(id);
      const destaque = apertado ? 1 : tem(id, 'mt-escolhida') ? 0.8 : tem(id, 'mt-sob') ? 0.55 : 0;
      p.aceso += (destaque - p.aceso) * seg(14);
      p.fundo += ((apertado ? 1 : 0) - p.fundo) * seg(22);
      const g = p.g;
      if (nome === 'b6' || nome === 'b7') g.rotation.x = -p.fundo * 0.42;
      else if (nome === 'b4' || nome === 'b5') g.position.y = g.userData.y0 - p.fundo * 0.018;
      else if (nome.startsWith('stick')) {
        const s = nome === 'stickL' ? 'l' : 'r';
        const m = s === 'r' && this.olhar ? this.olhar : { x: 0, y: 0 };
        const ax = THREE.MathUtils.clamp((on(`${s}x+`) ? 1 : 0) - (on(`${s}x-`) ? 1 : 0) + m.x, -1, 1);
        const ay = THREE.MathUtils.clamp((on(`${s}y+`) ? 1 : 0) - (on(`${s}y-`) ? 1 : 0) + m.y, -1, 1);
        p.rx += (ay * 0.42 - p.rx) * seg(16);
        p.ry += (ax * 0.42 - p.ry) * seg(16);
        g.rotation.set(p.rx, p.ry, 0);
        g.position.z = g.userData.z0 - p.fundo * 0.03;
      } else if (!nome.startsWith('aro')) g.position.z = g.userData.z0 - p.fundo * (nome === 'tp' ? 0.012 : 0.022);
      const cor = apertado ? ROSA : tem(id, 'mt-escolhida') ? LARANJA : ROSA;
      for (const m of p.mats) {
        m.m.color.copy(m.cor).lerp(cor, p.aceso * 0.55);
        if (!m.m.emissiveMap) m.m.emissive.copy(m.emissiva).lerp(cor, p.aceso * 0.6);
      }
    }
    tudo.renderer.render(tudo.cena, tudo.camera);
    this.desenharLinhas();
  }

  desenharLinhas() {
    const v = new THREE.Vector3();
    for (let i = 0; i < this.rotulos.length; i++) {
      const r = this.rotulos[i];
      const p = tudo.pecas[PECA[r.id] || r.id];
      if (!p || !r.sai) continue;
      v.copy(p.ponto).applyMatrix4(p.g.matrixWorld).project(tudo.camera);
      const x = (v.x * 0.5 + 0.5) * this.w;
      const y = (-v.y * 0.5 + 0.5) * this.h;
      const [sx, sy] = r.sai;
      // a linha sai reta do rótulo e dobra até a peça
      const mx = r.lado === 'd' || r.lado === 'e' ? sx + (x - sx) * 0.45 : sx;
      const my = r.lado === 'd' || r.lado === 'e' ? sy : sy + (y - sy) * 0.45;
      this.caminhos[i].setAttribute('d', `M${sx.toFixed(1)} ${sy.toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)}`);
      this.pontos[i].setAttribute('cx', x.toFixed(1));
      this.pontos[i].setAttribute('cy', y.toFixed(1));
      // o analógico andando acende o rótulo dele (as direções não têm rótulo próprio)
      const s = r.id === 'b10' ? 'l' : r.id === 'b11' ? 'r' : null;
      const mouse = s === 'r' && this.olhar && Math.hypot(this.olhar.x, this.olhar.y) > 0.15;
      r.el.classList.toggle('mt-eixo', !!s && (mouse || ['x-', 'x+', 'y-', 'y+'].some((d) => this.marca[s + d]?.classList.contains('mt-on'))));
      const ativo = ['mt-on', 'mt-sob', 'mt-escolhida', 'mt-eixo'].some((c) => r.el.classList.contains(c));
      this.caminhos[i].classList.toggle('mt-ativo', ativo);
      this.pontos[i].classList.toggle('mt-ativo', ativo);
    }
  }
}

// Chateau de Popeye : site 3D navigable. Donnees exportees de la maquette (source/web.py, web_interieurs.py,
// web_textures.py) ; aucune geometrie n'est inventee ici : le moteur ne fait que montrer, eclairer et laisser marcher.
import * as THREE from 'three';
import { chargerTextures, U } from './materiaux.js';
import { creerCiel, Soleil, Terrain, creerEau, creerCascade, Foret, creerChateau } from './monde.js';
import { Salles, Portes } from './interieurs.js';
import { Joueur } from './joueur.js';
import { Controles } from './controles.js';
import { Realisateur, listeCartes, cadre, fovPour } from './visite.js';
import { stock, binaire } from './outils.js';

const BASE = './';
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const tactile = matchMedia('(pointer: coarse)').matches || /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
const dpr = Math.min(devicePixelRatio || 1, 3);

// ------------------------------------------------------------------ qualite
const NIVEAUX = {
	basse: { mobile: true, pr: Math.min(dpr, 1.25), prMax: Math.min(dpr, 1.5), ombre: 1024, ciel: 256, reflets: 0, lampes: 3, aniso: 2 },
	moyenne: { mobile: true, pr: Math.min(dpr, 2), prMax: Math.min(dpr, 2), ombre: 2048, ciel: 512, reflets: 0, lampes: 4, aniso: 4 },
	haute: { mobile: false, pr: Math.min(dpr, 2), prMax: Math.min(dpr, 2), ombre: 4096, ciel: 1024, reflets: 1024, lampes: 6, aniso: 8 },
};
let niveau = params.get('q') || stock.lire('qualite', 'auto');
if (!NIVEAUX[niveau]) niveau = tactile ? 'moyenne' : 'haute';
const Q = NIVEAUX[niveau];
const FOV_LIBRE = tactile ? 66 : 62;
// nettete de l'image : automatique (definition ajustee a la fluidite), haute (x2 fixe), maximale (definition de l'ecran)
const NETTETE = { auto: 0, haute: Math.min(dpr, 2), max: dpr };
let nettete = stock.lire('nettete', 'auto'); if (!(nettete in NETTETE)) nettete = 'auto';

// ------------------------------------------------------------------ rendu
const canvas = $('vue');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false, preserveDrawingBuffer: params.has('capture') });
let pr = NETTETE[nettete] || Q.pr;
// taille du canevas telle que la page l'affiche (sur iPhone, innerHeight et 100dvh different : image etiree, donc floue)
const largeur = () => canvas.clientWidth || innerWidth, hauteur = () => canvas.clientHeight || innerHeight;
function appliquerResolution(n) { pr = n; renderer.setPixelRatio(pr); renderer.setSize(largeur(), hauteur(), false); }
appliquerResolution(pr);
renderer.toneMapping = THREE.AgXToneMapping; renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0xd9a070, 0.00008);
const camera = new THREE.PerspectiveCamera(FOV_LIBRE, largeur() / hauteur(), 0.2, 16000);
camera.rotation.order = 'YXZ';

// ------------------------------------------------------------------ chargement
const poids = { tex: 0.22, terrain: 0.34, arbres: 0.14, chateau: 0.12, salles: 0.04, construire: 0.14 };
const avance = {};
const progres = (k, f) => {
	avance[k] = f; let t = 0; for (const [n, w] of Object.entries(poids)) t += w * (avance[n] || 0);
	$('progres').style.width = (t * 100).toFixed(1) + '%';
};
const etat = (t) => { $('etat').textContent = t; };

const M = {};      // le monde
async function demarrer() {
	etat('Plans, cotes et point de vue…');
	const sceneJson = await (await fetch(BASE + 'data/scene.json')).json();
	const sallesJson = await (await fetch(BASE + 'data/interieurs.json')).json();
	const cartesIdx = await fetch(BASE + 'cartes/index.json').then(r => r.ok ? r.json() : {}).catch(() => ({}));
	M.json = sceneJson;
	etat('Matières (pierre, ardoise, bois, enduit)…');
	const [, bufTerrain, bufArbres] = await Promise.all([
		chargerTextures(BASE, Q.aniso, f => progres('tex', f)),
		binaire(BASE + 'data/terrain.bin.txt', f => progres('terrain', f), sceneJson.fichiers?.['terrain.bin.txt']),
		binaire(BASE + 'data/arbres.bin.txt', f => progres('arbres', f), sceneJson.fichiers?.['arbres.bin.txt']),
	]);
	etat('Ciel du couchant…');
	const vs = sceneJson.soleil.vers_soleil, dirSoleil = new THREE.Vector3(vs[0], vs[2], -vs[1]).normalize();
	creerCiel(renderer, scene, dirSoleil, Q);
	M.soleil = new Soleil(scene, dirSoleil, Q);
	etat('Terrain, fleuve et forêts…');
	M.terrain = new Terrain(bufTerrain, Q); M.terrain.construire(scene); progres('construire', 0.3);
	M.eau = creerEau(scene, M.soleil, Q);
	creerCascade(scene, sceneJson.cascade, sceneJson.cascade.y_bas);
	M.foret = new Foret(bufArbres, scene, Q); progres('construire', 0.5);
	etat('Château…');
	const ch = await creerChateau(BASE + 'data/chateau.glb.txt', scene, f => progres('chateau', f * 0.9), sceneJson.fichiers?.['chateau.glb.txt']); progres('chateau', 1);
	M.chateau = ch.groupe; M.bvh = ch.bvh;
	etat('Salles et portes…');
	M.salles = new Salles(scene, BASE, Q); await M.salles.charger(sallesJson); progres('salles', 1);
	M.portes = new Portes(scene, M, M.salles); M.portes.construire(sceneJson.portes, M.bvh);
	progres('construire', 0.8);
	M.joueur = new Joueur(camera, M);
	M.real = new Realisateur(camera);
	M.cartes = listeCartes(sceneJson, M.salles).map(c => ({ ...c, vignette: cartesIdx[c.id]?.vignette, ia: cartesIdx[c.id]?.ia }));
	M.ctrl = new Controles(canvas, M.joueur, { tap: toucher, vol: basculerVol, action: agir, echap: () => fermerMenu() });
	M.ctrl.actif = false;
	depart();
	etat('Préparation des matières…');
	M.terrain.maj(camera); M.foret.maj(camera.position);
	await renderer.compileAsync(scene, camera);
	progres('construire', 1);
	construireMenu();
	etat(`${sceneJson.chateau.triangles.toLocaleString('fr-FR')} triangles du château, ${M.portes.liste.length} portes, ${M.salles.liste.length} salles. Qualité : ${niveau}.`);
	$('entrer').disabled = false;
	if (params.has('capture')) { entrer(); const k = params.get('carte'); if (k) ouvrirCarte(M.cartes.find(c => c.id === k), true); }
	requestAnimationFrame(boucle);
}

function depart() {
	const v = params.get('vue');
	if (v && M.json.cameras[v]) { const c = M.json.cameras[v]; placerVue(c.pos, c.cible, true); return; }
	// sur la terrasse +210, devant la porte nord de la Couronne
	placerVue([118, 30, 210 + 1.65], [100, 18, 211.5], false);
}
function placerVue(pos, cible, vol) {
	const p = new THREE.Vector3(pos[0], pos[2], -pos[1]), c = new THREE.Vector3(cible[0], cible[2], -cible[1]);
	M.joueur.placer(p, c); M.joueur.basculerVol(vol); majMode();
}

// ------------------------------------------------------------------ interface
function entrer() {
	$('accueil').hidden = true; $('hud').hidden = false;
	M.ctrl.actif = true;
	if (tactile && !params.has('capture')) {
		const d = document.documentElement;
		(d.requestFullscreen?.({ navigationUI: 'hide' }) || Promise.resolve()).then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
	}
	message(tactile ? 'Pouce gauche : marcher. Glisser : regarder. ▲ deux fois : voler.' : 'ZQSD / WASD, souris pour regarder, F pour voler, E pour les portes.', 5000);
}
$('entrer').addEventListener('click', entrer);
$('b-portrait').addEventListener('click', () => document.body.classList.add('portrait-ok'));
$('b-plein').addEventListener('click', () => {
	if (document.fullscreenElement) document.exitFullscreen?.();
	else document.documentElement.requestFullscreen?.().then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
});
$('b-mode').addEventListener('click', basculerVol);
$('b-menu').addEventListener('click', ouvrirMenu);
$('b-fermer').addEventListener('click', fermerMenu);
$('b-action').addEventListener('click', agir);

let minuterie = 0;
function message(t, ms = 2600) {
	const m = $('message'); m.textContent = t; m.classList.add('vu');
	clearTimeout(minuterie); minuterie = setTimeout(() => m.classList.remove('vu'), ms);
}
function majMode() { $('mode-txt').textContent = M.joueur.vol ? 'Vol' : 'Marche'; }
function basculerVol() {
	if (M.real.actif()) return;
	M.joueur.basculerVol(); majMode();
	message(M.joueur.vol ? 'Vol : ▲ monter, ▼ descendre (posé au sol, on remarche).' : 'Marche.', 1800);
}

const rc = new THREE.Raycaster();
function toucher(x, y) {
	if (M.real.actif()) return;
	const b = canvas.getBoundingClientRect();
	rc.setFromCamera(new THREE.Vector2((x - b.left) / b.width * 2 - 1, -(y - b.top) / b.height * 2 + 1), camera);
	const o = M.portes.viser(rc.ray, 9);
	if (o) actionner(o);
}
function agir() {
	const dir = new THREE.Vector3(); camera.getWorldDirection(dir);
	const o = M.portes.proche(camera.position, dir, 3.6);
	if (o) actionner(o);
}
function actionner(o) {
	if (!M.portes.basculer(o, camera.position)) return;
	if (o.ouverte && !o.passage) message(o.exterieure ? 'La porte s\'ouvre sur le noir : l\'intérieur n\'est pas encore modélisé.' : 'Au-delà, la salle voisine n\'est pas encore modélisée.');
	if (o.ouverte && o.passage) message(o.salle.titre);
}

// ------------------------------------------------------------------ menu
function ouvrirMenu() { $('menu').hidden = false; M.ctrl.actif = false; }
function fermerMenu() { if ($('menu').hidden) { if (M.real.actif()) quitterCarte(); return; } $('menu').hidden = true; M.ctrl.actif = !M.real.actif(); }
function onglet(n) {
	document.querySelectorAll('.onglets [data-onglet]').forEach(b => b.classList.toggle('actif', b.dataset.onglet === n));
	for (const k of ['cartes', 'salles', 'visite', 'reglages']) $('o-' + k).hidden = k !== n;
	if (n === 'reglages') majInfo();
}
document.querySelectorAll('.onglets [data-onglet]').forEach(b => b.addEventListener('click', () => onglet(b.dataset.onglet)));

function construireMenu() {
	const g = $('o-cartes'); g.innerHTML = '';
	for (const c of M.cartes) {
		const b = document.createElement('button'); b.className = 'vignette';
		b.innerHTML = `<div class="img"${c.vignette ? ` style="background-image:url('${BASE}cartes/${c.vignette}')"` : ''}>${c.ia ? '<i>image d\'ambiance</i>' : ''}</div><span class="t"><b>${c.id}</b>${c.titre}</span>`;
		b.addEventListener('click', () => { $('menu').hidden = true; ouvrirCarte(c); });
		g.appendChild(b);
	}
	const s = $('o-salles'); s.innerHTML = '';
	for (const sa of M.salles.liste) {
		const b = document.createElement('button'); b.className = 'ligne';
		b.innerHTML = `<b>${sa.id}</b>${sa.titre}<small>sol +${sa.sol} m · ${sa.lampes.length} lampes · ${sa.triangles.toLocaleString('fr-FR')} triangles</small>`;
		b.addEventListener('click', () => { $('menu').hidden = true; M.ctrl.actif = true; allerSalle(sa); });
		s.appendChild(b);
	}
	const v = $('o-visite'); v.innerHTML = '';
	const tous = document.createElement('button'); tous.className = 'ligne';
	const dispo = M.json.plans.filter(p => !p.piece || M.salles.parId(p.piece));
	const duree = dispo.reduce((t, p) => t + p.duree, 0);
	tous.innerHTML = `<b>Tout</b>Visite complète du storyboard<small>${dispo.length} plans sur ${M.json.plans.length}, ${Math.round(duree / 60)} min ${duree % 60} s (les plans des salles pas encore modélisées sont sautés)</small>`;
	tous.addEventListener('click', () => { $('menu').hidden = true; lancerVisite(dispo); });
	v.appendChild(tous);
	for (const p of M.json.plans) {
		const ok = !p.piece || M.salles.parId(p.piece);
		const b = document.createElement('button'); b.className = 'ligne' + (ok ? '' : ' inactif');
		b.innerHTML = `<b>${p.id}</b>${p.titre}<small>${p.duree} s · ${p.focale} mm · ${p.lieu === 'int' ? 'intérieur ' + p.piece : 'extérieur'}${ok ? '' : ' · à venir'} · ${p.note || ''}</small>`;
		if (ok) b.addEventListener('click', () => { $('menu').hidden = true; lancerVisite([p]); });
		v.appendChild(b);
	}
	const r = $('o-reglages');
	r.innerHTML = `
		<label>Netteté de l'image <select id="r-n"><option value="auto">automatique (fluidité d'abord)</option><option value="haute">haute (× 2)</option><option value="max">maximale (définition de l'écran)</option></select></label>
		<p id="r-info" style="opacity:.7;font-size:13px;margin:0"></p>
		<label>Qualité <select id="r-q"><option value="auto">automatique</option><option value="basse">basse</option><option value="moyenne">moyenne</option><option value="haute">haute</option></select> <small>(recharge la page)</small></label>
		<label>Sensibilité du regard <input id="r-s" type="range" min="0.4" max="2.2" step="0.05"></label>
		<label><input id="r-i" type="checkbox"> Inverser le regard vertical</label>
		<p style="opacity:.7;font-size:13px">Pouce gauche : se déplacer (au bord : courir). Glisser ailleurs : regarder. ▲ : sauter, deux fois vite : voler. En vol : ▲ monter, ▼ descendre ; posé au sol, on remarche. Toucher une porte, ou le bouton « Ouvrir » : ouvrir et fermer.</p>
		<p style="opacity:.55;font-size:12px">Source : ${M.json.source?.commit || ''}. Données : maquette exportée de spec.py (château ${M.json.chateau.triangles.toLocaleString('fr-FR')} triangles, terrain ${M.json.terrain.nx} × ${M.json.terrain.ny}, ${M.salles.liste.length} salles).</p>`;
	$('r-n').value = nettete;
	$('r-n').addEventListener('change', e => { nettete = e.target.value; stock.ecrire('nettete', nettete); plancher = 0; essai = null; appliquerResolution(NETTETE[nettete] || Q.pr); });
	$('r-q').value = stock.lire('qualite', 'auto');
	$('r-q').addEventListener('change', e => { stock.ecrire('qualite', e.target.value); location.reload(); });
	$('r-s').value = M.ctrl.sensi; $('r-s').addEventListener('input', e => { M.ctrl.sensi = +e.target.value; stock.ecrire('sensi', e.target.value); });
	$('r-i').checked = M.ctrl.inverse; $('r-i').addEventListener('change', e => { M.ctrl.inverse = e.target.checked; stock.ecrire('inverse', e.target.checked ? '1' : '0'); });
}

// ------------------------------------------------------------------ cartes postales et visite
let retour = null;
function modeCinema(on) {
	$('carte').hidden = !on;
	for (const id of ['zone-joy', 'fleches', 'viseur', 'haut-gauche', 'haut-centre']) $(id).hidden = on;
	M.ctrl.actif = !on;
	if (on) dimensionnerCadre();
}
function dimensionnerCadre() { const c = cadre(); const f = $('cadre'); f.style.width = c.w + 'px'; f.style.height = c.h + 'px'; }
function ouvrirCarte(c, instant) {
	retour = retour || { p: M.joueur.pos.clone(), lacet: M.joueur.lacet, tangage: M.joueur.tangage, vol: M.joueur.vol };
	modeCinema(true);
	$('carte-ia').classList.remove('vu'); $('carte-ia').removeAttribute('src');
	$('carte-titre').textContent = `${c.id} · ${c.titre}`; $('carte-note').textContent = c.note || `focale ${c.focale} mm`;
	$('b-ia').hidden = !c.ia; $('b-ia').textContent = 'Image d\'ambiance'; $('b-reprendre').hidden = false;
	if (c.ia) $('carte-ia').src = BASE + 'cartes/' + c.ia;
	M.real.carte(c, undefined, instant ? 0.001 : undefined);
}
$('b-ia').addEventListener('click', () => {
	const i = $('carte-ia'); i.classList.toggle('vu');
	$('b-ia').textContent = i.classList.contains('vu') ? 'Maquette 3D' : 'Image d\'ambiance';
});
$('b-reprendre').addEventListener('click', () => {
	const d = new THREE.Vector3(); camera.getWorldDirection(d);
	M.joueur.placer(camera.position.clone(), camera.position.clone().add(d));
	M.joueur.basculerVol(true); majMode();
	M.real.arreter(); retour = null; modeCinema(false); camera.fov = FOV_LIBRE; camera.updateProjectionMatrix();
});
$('b-carte-fermer').addEventListener('click', quitterCarte);
function quitterCarte() {
	M.real.arreter(); modeCinema(false);
	if (retour) {
		M.joueur.pos.copy(retour.p); M.joueur.lacet = retour.lacet; M.joueur.tangage = retour.tangage; M.joueur.basculerVol(retour.vol); M.joueur.vit.set(0, 0, 0); majMode();
		retour = null;
	}
	camera.fov = FOV_LIBRE; camera.updateProjectionMatrix();
}
function lancerVisite(plans) {
	retour = retour || { p: M.joueur.pos.clone(), lacet: M.joueur.lacet, tangage: M.joueur.tangage, vol: M.joueur.vol };
	modeCinema(true); $('b-ia').hidden = true; $('b-reprendre').hidden = false; $('carte-ia').classList.remove('vu');
	M.real.visite(plans, (p, i) => {
		if (!p) { quitterCarte(); message('Fin de la visite.'); return; }
		$('carte-titre').textContent = `${p.id} · ${p.titre}`; $('carte-note').textContent = p.note || '';
	});
}

function allerSalle(sa) {
	// depuis une carte postale ou la visite : on rend la main au joueur
	if (M.real.actif()) { M.real.arreter(); retour = null; modeCinema(false); camera.fov = FOV_LIBRE; camera.updateProjectionMatrix(); }
	// point de depart : camera d'un plan du storyboard dans cette salle, sinon un endroit libre pres du centre
	const plan = M.json.plans.find(p => p.piece === sa.id);
	let pos, cible;
	if (plan) {
		const k = 0; const a = plan.pos[k], b = plan.cible[k];
		pos = new THREE.Vector3(a[0], sa.sol + 1.65, -a[1]); cible = new THREE.Vector3(b[0], b[2], -b[1]);
	} else {
		const R = sa.interieur.rect, C = sa.interieur.cercle;
		const cx = R ? (R[0] + R[1]) / 2 : C[0], cy = R ? (R[2] + R[3]) / 2 : C[1];
		const ry = R ? (R[3] - R[2]) / 2 : C[2], rx = R ? (R[1] - R[0]) / 2 : C[2];
		const essais = [[0, 0], [0, 0.6], [0, -0.6], [0.6, 0], [-0.6, 0], [0.5, 0.5], [-0.5, -0.5], [0.75, 0], [0, 0.75]];
		for (const [a, b] of essais) {
			const p = new THREE.Vector3(cx + a * rx, sa.sol + 1.65, -(cy + b * ry));
			if (libre(p)) { pos = p; break; }
		}
		pos = pos || new THREE.Vector3(cx, sa.sol + 1.65, -cy);
		cible = new THREE.Vector3(cx, sa.sol + 1.65, -cy); if (cible.distanceTo(pos) < 1) cible.x += 5;
	}
	M.joueur.placer(pos, cible); M.joueur.basculerVol(false); majMode();
	message(sa.titre, 3200);
}
function libre(p) {
	const j = M.joueur, s = j.seg;
	s.start.set(p.x, p.y - 0.2, p.z); s.end.set(p.x, p.y - 1.33, p.z);
	const a = s.start.clone(); j.collisions(s);
	return s.start.distanceTo(a) < 0.02;
}

// ------------------------------------------------------------------ boucle
const horloge = new THREE.Timer(); horloge.connect?.(document);
let ema = 16.7, chrono = 0, bonnes = 0, salleAvant = null, essai = null, plancher = 0, plancherT = 0;
const loin = new THREE.Vector3(1e9, 1e9, 1e9), moinsLoin = new THREE.Vector3(-1e9, -1e9, -1e9);
const dirCam = new THREE.Vector3(), centreOmbre = new THREE.Vector3();

function boucle() {
	requestAnimationFrame(boucle);
	horloge.update(); const dt = Math.min(horloge.getDelta(), 0.1), t = horloge.getElapsed();
	U.uTemps.value = t;
	if (M.real.actif()) M.real.maj(dt);
	else { M.ctrl.lire(); M.joueur.maj(dt); M.joueur.appliquerCamera(); if (Math.abs(camera.fov - FOV_LIBRE) > 0.01) { camera.fov = FOV_LIBRE; camera.updateProjectionMatrix(); } }
	camera.updateMatrixWorld();
	camera.getWorldDirection(dirCam);
	const cp = camera.position;

	// salles : celle ou l'on est, ou celle qu'on voit par une porte ouverte
	const ici = M.salles.contenant(cp);
	M.portes.maj(dt, camera, ici);
	let parPorte = null;
	for (const { o, d } of M.portes.tunnels) if (d < 70 && o.salle !== ici) { parPorte = o.salle; break; }
	for (const s of M.salles.liste) {
		s.groupe.visible = s === ici || s === parPorte;
		s.uni.uSalleClip.value = s === ici ? 0 : 1;
	}
	const [cmin, cmax] = [U.uCoupeMin.value, U.uCoupeMax.value];
	if (ici) { cmin[0].copy(ici.bb.min).add(new THREE.Vector3(-0.05, -0.7, -0.05)); cmax[0].copy(ici.bb.max).add(new THREE.Vector3(0.05, 0.5, 0.05)); }
	else { cmin[0].copy(loin); cmax[0].copy(moinsLoin); }
	if (parPorte) { cmin[1].set(parPorte.dedans.min.x, parPorte.sol - 0.7, parPorte.dedans.min.z); cmax[1].set(parPorte.dedans.max.x, parPorte.haut + 0.05, parPorte.dedans.max.z); }
	else { cmin[1].copy(loin); cmax[1].copy(moinsLoin); }
	if (ici !== salleAvant) { if (ici && !M.real.actif()) message(ici.titre, 2400); salleAvant = ici; }

	// lampes : les plus proches des salles visibles
	const lampes = [];
	for (const s of M.salles.liste) if (s.groupe.visible) for (const p of s.lampesV) lampes.push({ p, d: p.distanceToSquared(cp) });
	lampes.sort((a, b) => a.d - b.d);
	M.salles.lampes.forEach((l, i) => {
		const x = lampes[i];
		if (x) { l.position.copy(x.p); l.intensity = 75 * (0.94 + 0.06 * Math.sin(t * 7.3 + i * 1.7)); } else l.intensity = 0;
	});

	// ombres : zone autour du regard, plus large en vol et pour les vues lointaines
	const sol = Math.max(M.terrain.hauteurT(cp.x, cp.z), 0);
	let R;
	if (M.real.actif()) {
		const d = M.real.mode === 'transition' ? 300 : Math.min(cp.distanceTo(M.real.cible), 1400);
		R = THREE.MathUtils.clamp(d * 0.6, 120, 760); centreOmbre.copy(cp).addScaledVector(dirCam, Math.min(d, R * 1.2));
	} else if (M.joueur.vol) {
		R = THREE.MathUtils.clamp(90 + 1.1 * (cp.y - sol), 110, 800);
		centreOmbre.set(dirCam.x, 0, dirCam.z).normalize().multiplyScalar(R * 0.55).add(cp);
	} else {
		R = ici ? 60 : 105; centreOmbre.set(dirCam.x, 0, dirCam.z).normalize().multiplyScalar(R * 0.5).add(cp);
	}
	M.soleil.maj(centreOmbre, R);
	// plan proche : pres des murs en marchant, plus loin en vol pour garder la precision
	const near = M.real.actif() ? THREE.MathUtils.clamp(cp.distanceTo(M.real.cible) * 0.004, 0.15, 3) : (M.joueur.vol ? THREE.MathUtils.clamp((cp.y - sol) * 0.008, 0.2, 3) : 0.15);
	if (Math.abs(camera.near - near) > 0.02) { camera.near = near; camera.updateProjectionMatrix(); }

	M.terrain.maj(camera); M.foret.maj(cp); M.eau.maj(t);
	resolution(dt);
	renderer.render(scene, camera);

	// interface
	const lacet = Math.atan2(-dirCam.x, -dirCam.z);
	$('aiguille').style.transform = `rotate(${lacet}rad)`;
	if (!M.real.actif()) {
		$('lieu').textContent = ici ? ici.titre : `${M.joueur.vol ? 'Vol · ' : ''}altitude ${Math.round(cp.y - 1.65)} m`;
		const o = M.portes.proche(cp, dirCam, 3.6);
		const b = $('b-action');
		if (o) { b.hidden = false; b.textContent = o.ouverte ? 'Fermer' : 'Ouvrir'; } else b.hidden = true;
	}

}

// resolution dynamique, appelee avant le rendu (redimensionner le canevas l'efface : apres le rendu, image noire).
// Telephone : viser au moins 30 images/s, ordinateur 50. Un telephone plafonne a 30 images/s (economie d'energie)
// ne gagne rien a baisser la definition : si une baisse n'accelere pas le rendu, on revient et on ne descend plus.
function majInfo() { const i = $('r-info'); if (i) i.textContent = `Image : ${renderer.domElement.width} × ${renderer.domElement.height} pixels (× ${pr.toFixed(2)}), ${Math.round(1000 / ema)} images/s`; }
const SEUIL = tactile ? { baisser: 38, monter: 26 } : { baisser: 24, monter: 18 };
const PR_MIN = tactile ? Math.min(dpr, 1) : 0.75;
function resolution(dt) {
	ema = ema * 0.94 + dt * 1000 * 0.06; chrono += dt;
	if (chrono <= 1 || params.has('capture')) return;
	chrono = 0;
	if (!$('menu').hidden) majInfo();
	if (NETTETE[nettete]) { if (pr !== NETTETE[nettete]) appliquerResolution(NETTETE[nettete]); return; }
	if (essai) {        // deux secondes apres une baisse : a-t-elle accelere le rendu ?
		if (++essai.s < 2) return;
		if (ema > essai.ema * 0.9) { plancher = essai.avant; plancherT = 30; appliquerResolution(essai.avant); }      // revu dans 30 s
		essai = null; return;
	}
	if (plancherT > 0 && --plancherT === 0) plancher = 0;
	const bas = Math.max(PR_MIN, plancher);
	if (ema > SEUIL.baisser && pr > bas) { essai = { avant: pr, ema, s: 0 }; appliquerResolution(Math.max(pr * 0.85, bas)); bonnes = 0; }
	else if (ema < SEUIL.monter && pr < Q.prMax) { if (++bonnes >= 3) { appliquerResolution(Math.min(pr * 1.1, Q.prMax)); bonnes = 0; } }
	else bonnes = 0;
}

addEventListener('resize', () => {
	renderer.setSize(largeur(), hauteur(), false);
	camera.aspect = largeur() / hauteur();
	if (M.real?.mode === 'carte') camera.fov = fovPour(M.real.carteCourante.focale);
	camera.updateProjectionMatrix();
	if (!$('carte').hidden) dimensionnerCadre();
});

window.__site = { M, camera, renderer, scene, U, entrer, ouvrirCarte: (id) => ouvrirCarte(M.cartes.find(c => c.id === id)), allerSalle: (id) => allerSalle(M.salles.parId(id)), placerVue };

demarrer().catch(e => { console.error(e); etat('Erreur : ' + e.message); });

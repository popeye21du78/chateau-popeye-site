// Cartes postales (points de vue figes, cadrage 16:9 des rendus officiels) et visite guidee (storyboard de spec.PLANS).
import * as THREE from 'three';

const V = (p) => new THREE.Vector3(p[0], p[2], -p[1]);
const lisse = (t) => t * t * (3 - 2 * t);

// cadre 16:9 dans l'ecran ; fov vertical de l'ecran pour une focale (capteur 36 mm horizontal, comme Blender)
export function cadre() {
	const W = innerWidth, H = innerHeight, a = 16 / 9;
	return W / H > a ? { w: H * a, h: H } : { w: W, h: W / a };
}
export function fovPour(focale) {
	const hf = 2 * Math.atan(18 / focale), vf = 2 * Math.atan(Math.tan(hf / 2) / (16 / 9));
	const c = cadre();
	return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(vf / 2) * innerHeight / c.h));
}

export function listeCartes(scene, salles) {
	const out = [];
	for (const [id, c] of Object.entries(scene.cameras)) out.push({ id, titre: c.titre, pos: c.pos, cible: c.cible, focale: c.focale });
	// plans du storyboard retenus et instant du plan (0 debut, 1 fin) : ceux qui ne doublent pas une vue V et ne butent pas sur un mur
	const choix = { P02: 0.85, P05: 0.4, P06: 0.15, P07: 0.6, P08: 0.4, P17: 0.15, P18: 0.85, P11: 0.6, P12: 0.15, P13: 0.15, P14: 0.6, P20: 0.4 };
	for (const [id, t] of Object.entries(choix)) {
		const p = scene.plans.find(x => x.id === id); if (!p) continue;
		if (p.piece && !salles.parId(p.piece)) continue;
		const k = Math.min(p.pos.length - 1, Math.floor(p.pos.length * t));
		out.push({ id, titre: p.titre, note: p.note, pos: p.pos[k], cible: p.cible[k], focale: p.focale, piece: p.piece });
	}
	return out;
}

export class Realisateur {
	constructor(camera) {
		this.cam = camera; this.mode = null;       // null (libre), 'transition', 'carte', 'visite'
		this.a = { p: new THREE.Vector3(), c: new THREE.Vector3(), fov: 60 };
		this.b = { p: new THREE.Vector3(), c: new THREE.Vector3(), fov: 60 };
		this.t = 0; this.duree = 1;
		this.plans = null; this.i = 0; this.tp = 0;
		this.cible = new THREE.Vector3();
	}
	actif() { return this.mode !== null; }
	// vol de la camera vers un point de vue
	allerA(pos, cible, fov, duree, ensuite) {
		const c = this.cam;
		const dir = new THREE.Vector3(); c.getWorldDirection(dir);
		this.a.p.copy(c.position); this.a.c.copy(c.position).addScaledVector(dir, Math.max(pos.distanceTo(c.position) * 0.5, 30)); this.a.fov = c.fov;
		this.b.p.copy(pos); this.b.c.copy(cible); this.b.fov = fov;
		const d = pos.distanceTo(c.position);
		this.t = 0; this.duree = duree ?? THREE.MathUtils.clamp(0.8 + d / 900, 1.0, 3.2);
		this.mode = 'transition'; this.ensuite = ensuite;
		// arc : on monte pendant les longs trajets
		this.bosse = Math.min(d * 0.18, 260);
	}
	carte(c, fin, duree) {
		this.carteCourante = c;
		this.allerA(V(c.pos), V(c.cible), fovPour(c.focale), duree, () => { this.mode = 'carte'; fin?.(); });
	}
	visite(plans, rappel) {
		this.plans = plans; this.i = 0; this.tp = 0; this.rappel = rappel;
		this.mode = 'visite'; rappel?.(plans[0], 0);
	}
	arreter() { this.mode = null; this.plans = null; }
	maj(dt) {
		const c = this.cam;
		if (this.mode === 'transition') {
			this.t += dt / this.duree; const k = lisse(Math.min(this.t, 1));
			c.position.lerpVectors(this.a.p, this.b.p, k); c.position.y += Math.sin(Math.PI * k) * this.bosse;
			this.cible.lerpVectors(this.a.c, this.b.c, k);
			c.fov = THREE.MathUtils.lerp(this.a.fov, this.b.fov, k); c.updateProjectionMatrix();
			c.lookAt(this.cible);
			if (this.t >= 1) { this.mode = null; this.ensuite?.(); }
		} else if (this.mode === 'carte') {
			c.position.copy(this.b.p); c.lookAt(this.b.c);
			if (c.fov !== this.b.fov) { c.fov = this.b.fov; c.updateProjectionMatrix(); }
		} else if (this.mode === 'visite') {
			const p = this.plans[this.i];
			this.tp += dt;
			const n = p.pos.length, f = Math.min(this.tp * 10, n - 1), i0 = Math.floor(f), i1 = Math.min(i0 + 1, n - 1), k = f - i0;
			c.position.copy(V(p.pos[i0])).lerp(V(p.pos[i1]), k);
			this.cible.copy(V(p.cible[i0])).lerp(V(p.cible[i1]), k);
			c.lookAt(this.cible);
			const fov = fovPour(p.focale); if (Math.abs(c.fov - fov) > 1e-3) { c.fov = fov; c.updateProjectionMatrix(); }
			if (this.tp >= p.duree) {
				this.i++; this.tp = 0;
				if (this.i >= this.plans.length) { this.mode = null; this.rappel?.(null); }
				else this.rappel?.(this.plans[this.i], this.i);
			}
		}
	}
}

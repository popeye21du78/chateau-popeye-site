// Le visiteur : marche avec gravite et collisions (capsule contre les BVH du chateau et des salles, sol du terrain),
// vol libre a la Minecraft (double appui sur monter), portes fermees bloquantes, passages par les portes ouvertes.
import * as THREE from 'three';

const OEIL = 1.65, RAYON = 0.32, HAUT_CAPS = 0.12;
const G = -24, SAUT = 7.6;

export class Joueur {
	constructor(camera, monde) {
		this.cam = camera; this.monde = monde;     // monde : { terrain, bvh, salles, portes }
		this.pos = new THREE.Vector3();            // position de l'oeil
		this.vit = new THREE.Vector3();
		this.lacet = 0; this.tangage = 0;          // radians
		this.vol = false; this.auSol = false;
		this.entree = { avance: 0, lateral: 0, monter: false, descendre: false };
		this.seg = new THREE.Line3(); this.boite = new THREE.Box3();
		this._a = new THREE.Vector3(); this._b = new THREE.Vector3(); this._c = new THREE.Vector3(); this._d = new THREE.Vector3();
		this.dernierSur = new THREE.Vector3();
		this.sain = new THREE.Vector3();           // derniere position hors des volumes pleins
		this.rayon = new THREE.Ray();
		this.salle = null;
	}
	placer(p, cible) {
		this.pos.copy(p); this.vit.set(0, 0, 0);
		if (cible) {
			const d = cible.clone().sub(p);
			this.lacet = Math.atan2(-d.x, -d.z); this.tangage = Math.atan2(d.y, Math.hypot(d.x, d.z));
		}
		this.dernierSur.copy(p); this.sain.copy(p);
	}
	regarder(dx, dy) {
		this.lacet -= dx; this.tangage = THREE.MathUtils.clamp(this.tangage - dy, -1.5, 1.5);
	}
	sauter() { if (!this.vol && this.auSol) { this.vit.y = SAUT; this.auSol = false; } }
	basculerVol(v = !this.vol) { this.vol = v; if (v) this.vit.y = Math.max(this.vit.y, 0); }
	hauteurSol() { return this.monde.terrain.hauteurT(this.pos.x, this.pos.z); }

	vitesseVol() {
		const h = Math.max(this.pos.y - Math.max(this.hauteurSol(), 0), 0);
		return Math.min(14 + 0.22 * h, 140);
	}

	maj(dt) {
		dt = Math.min(dt, 0.05);
		const e = this.entree;
		const av = new THREE.Vector3(-Math.sin(this.lacet), 0, -Math.cos(this.lacet));
		const dr = new THREE.Vector3(Math.cos(this.lacet), 0, -Math.sin(this.lacet));
		const m = Math.min(Math.hypot(e.avance, e.lateral), 1);
		// courbe de reponse : precision au centre, pleine vitesse au bord, course au-dela de 0,92
		const vmax = this.vol ? this.vitesseVol() : (m > 0.92 ? 9.5 : 5.2);
		const voulu = new THREE.Vector3().addScaledVector(av, e.avance).addScaledVector(dr, e.lateral);
		if (voulu.lengthSq() > 1) voulu.normalize();
		voulu.multiplyScalar(vmax * (m > 0 ? Math.pow(m, 1.4) / m : 0));
		if (this.vol) {
			voulu.y = ((e.monter ? 1 : 0) - (e.descendre ? 1 : 0)) * vmax * 0.8;
			const k = 1 - Math.exp(-dt * 7);
			this.vit.lerp(voulu, k);
		} else {
			const k = 1 - Math.exp(-dt * (this.auSol ? 16 : 4));
			this.vit.x += (voulu.x - this.vit.x) * k; this.vit.z += (voulu.z - this.vit.z) * k;
			this.vit.y += G * dt;
			if (e.monter) this.sauter();
		}
		// sous-pas : jamais plus de 0,25 m par pas, la capsule ne traverse pas les murs
		const n = Math.min(Math.ceil(this.vit.length() * dt / 0.25) || 1, 12);
		for (let i = 0; i < n; i++) this.pas(dt / n);
		this.salle = this.monde.salles.contenant(this.pos);
		// filet de securite : jamais dans un volume plein du chateau (on y verrait les murs par l'envers)
		if (!this.salle && !this.monde.portes.dansTunnel(this.pos, 0.05)) {
			if (this.dansPlein()) { this.pos.copy(this.sain); this.vit.set(0, 0, 0); this.dernierSur.copy(this.sain); }
			else this.sain.copy(this.pos);
		}
	}

	// l'oeil est-il dans un volume plein ? (le premier triangle au-dessus est vu par-dessous alors qu'il regarde vers le haut)
	dansPlein() {
		this.rayon.set(this.pos, this._a.set(0, 1, 0));
		const h = this.monde.bvh.raycastFirst(this.rayon, THREE.DoubleSide);
		return !!(h && h.face && h.face.normal.y > 0.2);
	}

	pas(dt) {
		const p = this.pos, v = this.vit;
		p.addScaledVector(v, dt);
		const seg = this.seg;
		seg.start.set(p.x, p.y + HAUT_CAPS - RAYON, p.z);
		seg.end.set(p.x, p.y - OEIL + RAYON, p.z);
		const avant = this._d.copy(seg.end);
		this.collisions(seg);
		// sol du terrain (et de l'eau, ou l'on marche a gue)
		const hs = Math.max(this.monde.terrain.hauteurT(seg.end.x, seg.end.z), -1.1);
		let solTerrain = false;
		if (seg.end.y - RAYON < hs) { const d = hs - (seg.end.y - RAYON); seg.start.y += d; seg.end.y += d; solTerrain = true; }
		const delta = this._c.subVectors(seg.end, avant);
		const surSol = solTerrain || delta.y > Math.abs(dt * v.y) * 0.25 + 1e-5;
		p.set(seg.end.x, seg.end.y - RAYON + OEIL, seg.end.z);
		if (surSol && v.y <= 0) {
			v.y = 0; this.auSol = true;
			if (this.vol && this.entree.descendre) this.vol = false;     // on se pose en descendant
		} else {
			this.auSol = false;
			if (delta.lengthSq() > 1e-10) { const d = delta.normalize(); v.addScaledVector(d, -Math.min(d.dot(v), 0)); }
		}
		// limites du monde et filet de securite
		p.x = THREE.MathUtils.clamp(p.x, -4000, 5000); p.z = THREE.MathUtils.clamp(p.z, -4500, 4500);
		if (p.y > 2500) { p.y = 2500; v.y = Math.min(v.y, 0); }
		if (p.y < hs - 3) p.copy(this.dernierSur);
		else if (this.auSol) this.dernierSur.copy(p);
	}

	collisions(seg) {
		const { bvh, salles, portes } = this.monde;
		const boite = this.boite, r = RAYON, pt = this._a, pc = this._b;
		const salle = salles.contenant(seg.end);
		// triangles exterieurs ignores : dans un tunnel de porte ouverte, ou dans le volume interieur de la salle
		const ignorer = (q) => (portes.tunnels.length && portes.ignorerTunnel(q)) || (salle && salle.dedans.containsPoint(q));
		const cast = (b, filtre) => {
			boite.makeEmpty(); boite.expandByPoint(seg.start); boite.expandByPoint(seg.end);
			boite.min.addScalar(-r); boite.max.addScalar(r);
			b.shapecast({
				intersectsBounds: bx => bx.intersectsBox(boite),
				intersectsTriangle: tri => {
					const d = tri.closestPointToSegment(seg, pt, pc);
					if (d >= r) return;
					if (filtre && filtre(pt)) return;
					let dir;
					if (d < 1e-6) { dir = tri.getNormal(this._c); } else dir = pc.sub(pt).multiplyScalar(1 / d);
					const k = r - d;
					seg.start.addScaledVector(dir, k); seg.end.addScaledVector(dir, k);
				},
			});
		};
		cast(bvh, ignorer);
		for (const s of salles.liste) {
			if (s.bb.distanceToPoint(seg.end) < 4) cast(s.bvh, null);
		}
		// vantaux : une porte fermee (ou qui ne mene nulle part) bloque le passage dans la baie
		for (const o of portes.liste) {
			if (o.passage && o.angle > 0.85) continue;
			if (!o.passage && o.exterieure) continue;           // le volume sombre de la maquette suffit
			const c = o.centre; if (Math.abs(c.x - seg.end.x) > 6 || Math.abs(c.z - seg.end.z) > 6) continue;
			this.bloquer(o, seg, r);
			if (o.fondInt) this.bloquerInterieur(o, seg, r);
		}
	}

	// passage ferme vu de la salle : on s'arrete au parement interieur, sans entrer dans l'epaisseur du mur
	bloquerInterieur(o, seg, r) {
		const ax = this._c.set(0, 1, 0).cross(o.n).normalize();
		for (const q of [seg.start, seg.end]) {
			const rel = q.clone().sub(o.fondInt);
			const u = rel.dot(ax), y = q.y - o.fondInt.y, nn = rel.dot(o.n);
			if (Math.abs(u) > o.largeur / 2 + r || y < -r || y > o.hauteur + r) continue;
			if (nn > -(r + 0.05) && nn < o.epMur + o.ep / 2) {
				const k = -(r + 0.05) - nn;
				seg.start.addScaledVector(o.n, k); seg.end.addScaledVector(o.n, k);
			}
		}
	}

	bloquer(o, seg, r) {
		const ax = this._c.set(0, 1, 0).cross(o.n).normalize();
		const epa = (o.exterieure ? o.ep / 2 + 0.1 : 0.15);
		const base = o.centre.clone().addScaledVector(o.n, o.exterieure ? 0 : -0.1);
		for (const q of [seg.start, seg.end]) {
			const rel = q.clone().sub(base);
			const u = rel.dot(ax), y = q.y - o.centre.y, nn = rel.dot(o.n);
			if (Math.abs(u) > o.largeur / 2 + r || y < -r || y > o.hauteur + r) continue;
			if (Math.abs(nn) < epa + r) {
				const cible = Math.sign(nn || 1) * (epa + r) - nn;
				seg.start.addScaledVector(o.n, cible); seg.end.addScaledVector(o.n, cible);
			}
		}
	}

	appliquerCamera() {
		const c = this.cam;
		c.position.copy(this.pos);
		c.rotation.set(this.tangage, this.lacet, 0, 'YXZ');
	}
}

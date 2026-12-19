// Salles interieures (exportees de interieurs3d.py), portes ouvrables, lampes.
// Une porte exterieure qui donne dans une salle modelisee est un passage : ouverte, elle creuse un tunnel
// (coupe des volumes exterieurs) et l'on entre. Les autres portes s'ouvrent sur le noir et restent fermees au pas.
import * as THREE from 'three';
import { toCreasedNormals, mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';
import { U, cartographier, materiauInterieur, materiauBois, materiauFer, materiauEmbrasure, patcher } from './materiaux.js';
import { chargerGLB } from './monde.js';

const V = (x, y, z) => new THREE.Vector3(x, z, -y);
const TYPES_PORTE = new Set(['P1', 'P2', 'P3']);

// ------------------------------------------------------------------ salles
export class Salles {
	constructor(scene, base, q) {
		this.scene = scene; this.base = base; this.q = q; this.liste = [];
		this.flammes = null; this.lampes = [];
		for (let i = 0; i < q.lampes; i++) {
			const l = new THREE.PointLight(new THREE.Color(1.0, 0.66, 0.34), 0, 48, 1.3);
			scene.add(l); this.lampes.push(l);
		}
	}
	async charger(infos) {
		for (const s of infos) {
			const parts = await chargerGLB(this.base + 'data/' + s.fichier, null, s.taille);
			const g = new THREE.Group(); g.name = s.id; g.visible = false;
			const R = s.interieur.rect, C = s.interieur.cercle;
			const uni = {
				uSalleClip: { value: 1 },
				uSalleRect: { value: R ? new THREE.Vector4(R[0], R[1], -R[3], -R[2]) : new THREE.Vector4() },
				uSalleRond: { value: C ? new THREE.Vector4(C[0], -C[1], C[2], 0) : new THREE.Vector4() },
			};
			const pourBVH = [];
			const boite = new THREE.Box3();
			for (const { nom, geo } of parts) {
				const fam = nom.split('__')[1] || 'MUR';
				pourBVH.push(geo); geo.computeBoundingBox(); boite.union(geo.boundingBox);
				const gg = cartographier(toCreasedNormals(geo, THREE.MathUtils.degToRad(fam === 'BOIS' || fam === 'FER' ? 50 : 34)));
				const m = new THREE.Mesh(gg, materiauInterieur(fam, uni));
				m.matrixAutoUpdate = false; m.castShadow = false; m.receiveShadow = false;
				g.add(m);
			}
			const mg = mergeGeometries(pourBVH.map(x => { const c = new THREE.BufferGeometry(); c.setAttribute('position', x.attributes.position); c.setIndex(x.index); return c; }));
			const bvh = new MeshBVH(mg);
			const [x0, x1, y0, y1] = s.emprise;
			const salle = {
				...s, groupe: g, bvh, uni, boite,
				bb: new THREE.Box3(new THREE.Vector3(x0, boite.min.y, -y1), new THREE.Vector3(x1, Math.max(boite.max.y, s.top), -y0)),
				lampesV: s.lampes.map(l => V(...l)),
				portesV: [],
			};
			// volume interieur (pour ignorer les volumes exterieurs pleins au pas et a l'affichage)
			const ri = R ? new THREE.Box3(new THREE.Vector3(R[0], s.sol + 0.05, -R[3]), new THREE.Vector3(R[1], s.haut + 0.05, -R[2]))
				: new THREE.Box3(new THREE.Vector3(C[0] - C[2], s.sol + 0.05, -C[1] - C[2]), new THREE.Vector3(C[0] + C[2], s.haut + 0.05, -C[1] + C[2]));
			salle.dedans = ri;
			if (salle.lampesV.length) {
				const fl = new THREE.InstancedMesh(Salles.geoFlamme, Salles.matFlamme, salle.lampesV.length);
				const m4 = new THREE.Matrix4();
				salle.lampesV.forEach((p, i) => fl.setMatrixAt(i, m4.makeTranslation(p.x, p.y - 0.35, p.z)));
				g.add(fl);
			}
			this.scene.add(g);
			this.liste.push(salle);
		}
	}
	static geoFlamme = new THREE.SphereGeometry(0.22, 10, 8);
	static matFlamme = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.0, 2.3, 0.9) });
	// salle contenant le point (repere du site)
	contenant(p, marge = 0.05) {
		for (const s of this.liste) {
			const b = s.bb;
			if (p.x > b.min.x + marge && p.x < b.max.x - marge && p.z > b.min.z + marge && p.z < b.max.z - marge && p.y > b.min.y - 0.6 && p.y < b.max.y + 1.0) return s;
		}
		return null;
	}
	parId(id) { return this.liste.find(s => s.id === id); }
}

// ------------------------------------------------------------------ portes
function feuille(l, h, arc, cote, ep) {
	// vantail (largeur l, hauteur h), gond en x = 0, vantail vers +x (cote = 1) ou -x (cote = -1) ; arc : partie de cintre
	const s = new THREE.Shape();
	const hr = arc ? Math.max(h - arc.r, 0.1) : h;
	s.moveTo(0, 0); s.lineTo(l, 0);
	if (arc) {
		// le vantail suit l'arc dont le centre est en x = arc.cx (repere du vantail)
		const n = 12;
		for (let i = 0; i <= n; i++) {
			const x = l - (l * i) / n; const dx = x - arc.cx;
			s.lineTo(x, hr + Math.sqrt(Math.max(arc.r * arc.r - dx * dx, 0)));
		}
	} else { s.lineTo(l, h); s.lineTo(0, h); }
	s.lineTo(0, 0);
	let g = new THREE.ExtrudeGeometry(s, { depth: ep, bevelEnabled: false, curveSegments: 1 });
	g.translate(0, 0, -ep / 2);
	if (cote < 0) g = miroirX(g);
	return g;
}

function miroirX(g) {
	// symetrie x -> -x en gardant les faces tournees vers l'exterieur (ordre des sommets inverse)
	g = g.index ? g.toNonIndexed() : g;
	g.scale(-1, 1, 1);
	for (const nom of Object.keys(g.attributes)) {
		const a = g.attributes[nom], k = a.itemSize, t = new Float32Array(k);
		for (let i = 0; i < a.count; i += 3) {
			for (let c = 0; c < k; c++) t[c] = a.array[(i + 1) * k + c];
			for (let c = 0; c < k; c++) a.array[(i + 1) * k + c] = a.array[(i + 2) * k + c];
			for (let c = 0; c < k; c++) a.array[(i + 2) * k + c] = t[c];
		}
		a.needsUpdate = true;
	}
	return g;
}

function bandes(l, h, cote) {
	const gs = [];
	for (const y of [0.18 * h, 0.5 * h, 0.8 * h]) gs.push(new THREE.BoxGeometry(l * 0.84, 0.08, 0.03).translate(cote * l * 0.46, Math.min(y, h - l * 0.6 - 0.2), 0));
	return gs;
}

export class Portes {
	constructor(scene, monde, salles) {
		this.scene = scene; this.salles = salles; this.liste = []; this.monde = monde;
		this.matBois = materiauBois(); this.matFer = materiauFer();
		this.matTableau = materiauEmbrasure('M1'); this.matSeuil = materiauEmbrasure('SOL');
		this.matNoir = patcher(new THREE.MeshBasicMaterial({ color: 0x050403, side: THREE.BackSide }), {});
		this.tunnels = [];
	}
	// pose les portes : celles de la maquette (exterieur) et celles des salles (refends, baies au sol)
	construire(portesExt, bvh) {
		const ray = new THREE.Ray(), dirs = [];
		const libre = (p, n) => {          // distance libre depuis p dans la direction n (bvh double face)
			let mn = Infinity;
			for (const a of [0, 0.5, -0.5]) {
				const d = n.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), a);
				ray.set(p, d); const h = bvh.raycastFirst(ray, THREE.DoubleSide);
				if (h && h.face && h.face.normal.dot(d) > 0) return 0;      // face vue de dos : on est dans un volume plein
				mn = Math.min(mn, h ? h.distance : Infinity);
			}
			return mn;
		};
		const portesSalles = this.salles.liste.flatMap(s => s.portes.map(p => ({ ...p, salle: s })));
		for (const d of portesExt) {
			const w = new THREE.Vector3(Math.cos(d.angle), 0, -Math.sin(d.angle));     // direction de la largeur
			const n = new THREE.Vector3(-w.z, 0, w.x).negate();                         // normale horizontale (sens a choisir)
			const c = V(d.x, d.y, d.z + Math.min(d.hauteur * 0.5, 2.0));
			const da = libre(c.clone().addScaledVector(n, d.epaisseur / 2 + 0.25), n), db = libre(c.clone().addScaledVector(n, -d.epaisseur / 2 - 0.25), n.clone().negate());
			let sens;
			if (da > 3.5 && db <= 3.5) sens = 1; else if (db > 3.5 && da <= 3.5) sens = -1; else if (da > 3.5 && db > 3.5) sens = da >= db ? 1 : -1; else continue;
			const nOut = n.clone().multiplyScalar(sens);
			// salle derriere ? (porte de salle au meme endroit, du cote interieur)
			let lien = null;
			for (const ps of portesSalles) {
				if (!TYPES_PORTE.has(ps.type)) continue;
				const pc = V(ps.x, ps.y, ps.z), dd = pc.clone().sub(V(d.x, d.y, ps.z));
				if (Math.abs(dd.dot(w)) < 0.6 && Math.abs(ps.z - d.z) < 0.6 && Math.abs(dd.dot(nOut)) < ps.epaisseur / 2 + 1.5) { lien = ps; ps.pris = true; break; }
			}
			this.ajouter({
				centre: V(d.x, d.y, d.z), w, n: nOut, largeur: d.largeur, hauteur: d.hauteur, ep: d.epaisseur, arc: d.forme === 'arc',
				face: d.epaisseur / 2 + 0.03, salle: lien?.salle || null, epMur: lien ? lien.epaisseur : 0, code: d.code, type: d.type, exterieure: true,
			});
		}
		// portes des salles non reliees a l'exterieur : vantail cote salle, noir derriere, toujours fermees au pas
		for (const ps of portesSalles) {
			if (ps.pris || ps.type === 'trappe') continue;
			const nOut = new THREE.Vector3(ps.nx, 0, -ps.ny), w = new THREE.Vector3(ps.tx, 0, -ps.ty);
			const centre = V(ps.x, ps.y, ps.z).addScaledVector(nOut, -ps.epaisseur / 2);   // parement interieur
			const porte = this.ajouter({
				centre, w, n: nOut.clone().negate(), largeur: ps.largeur, hauteur: ps.hauteur, ep: 0.2, arc: ps.forme === 'arc',
				face: -0.12, salle: null, interne: ps.salle, code: ps.code, type: ps.type, exterieure: false, ouvrable: TYPES_PORTE.has(ps.type),
			});
			// fond noir derriere la baie (l'espace voisin n'est pas encore modelise)
			const prof = ps.epaisseur + 2.5;
			const b = new THREE.Mesh(new THREE.BoxGeometry(ps.largeur + 0.6, ps.hauteur + 0.6, prof), this.matNoir);
			b.position.copy(V(ps.x, ps.y, ps.z + ps.hauteur / 2)).addScaledVector(nOut, prof / 2 - ps.epaisseur / 2 + 0.02);
			b.lookAt(b.position.clone().add(nOut)); b.updateMatrix(); b.matrixAutoUpdate = false;
			ps.salle.groupe.add(b);
			porte.fond = b;
		}
	}
	ajouter(o) {
		const g = new THREE.Group();
		const deux = o.largeur > 1.9;
		const l = deux ? o.largeur / 2 : o.largeur, r = o.largeur / 2;
		const ep = Math.min(0.14, 0.1 + o.largeur * 0.01);
		o.vantaux = [];
		for (const cote of deux ? [1, -1] : [1]) {
			const pivot = new THREE.Group();
			const gf = feuille(l, o.hauteur, o.arc ? { r, cx: r } : null, cote, ep);
			cartographierPorte(gf);
			const mf = new THREE.Mesh(gf, this.matBois); mf.castShadow = true; mf.receiveShadow = true;
			pivot.add(mf);
			for (const b of bandes(l, o.hauteur, cote)) { const mb = new THREE.Mesh(b, this.matFer); mb.position.z = ep / 2 + 0.015; pivot.add(mb); }
			const anneau = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.018, 6, 14), this.matFer);
			anneau.position.set(cote * l * 0.86, Math.min(1.05, o.hauteur * 0.45), ep / 2 + 0.05); pivot.add(anneau);
			pivot.position.x = cote > 0 ? -r : r;
			mf.userData.porte = o;
			g.add(pivot); o.vantaux.push({ pivot, cote });
		}
		// repere de la porte : x = largeur, y = haut, z = normale sortante ; vantail pose sur la face exterieure
		const ax = new THREE.Vector3(0, 1, 0).cross(o.n).normalize();
		const m = new THREE.Matrix4().makeBasis(ax, new THREE.Vector3(0, 1, 0), o.n);
		g.quaternion.setFromRotationMatrix(m);
		g.position.copy(o.centre).addScaledVector(o.n, o.face);
		this.scene.add(g);
		o.groupe = g; o.ouverte = false; o.angle = 0; o.cible = 0; o.ouvrable = o.ouvrable !== false;
		o.passage = !!o.salle;
		// tunnel : volume creuse dans les volumes exterieurs quand la porte est ouverte (du seuil, un peu dessous, au haut de la baie)
		if (o.passage) {
			const prof = o.ep / 2 + 0.9 + o.epMur + 0.2;
			const cz = (0.9 - (o.epMur + 0.2 + o.ep / 2)) / 2;
			const T = new THREE.Matrix4().compose(
				o.centre.clone().addScaledVector(o.n, cz).add(new THREE.Vector3(0, o.hauteur / 2, 0)),
				g.quaternion, new THREE.Vector3(o.largeur / 2 - 0.02, o.hauteur / 2 + 0.03, prof / 2 + 0.25));
			o.tunnel = T.clone().invert();
			o.tunnelMonde = T;
			o.fondInt = o.centre.clone().addScaledVector(o.n, -o.epMur);       // parement interieur, cote salle
			this.embrasure(o, g.quaternion, cz, prof / 2 + 0.25);
		}
		this.liste.push(o);
		return o;
	}
	// tableaux, arc et seuil de pierre dans l'epaisseur du mur : visibles quand le tunnel creuse les volumes exterieurs
	embrasure(o, quat, cz, demi) {
		const l = o.largeur, h = o.hauteur, r = l / 2, hr = o.arc ? Math.max(h - r, 0.1) : h;
		const z0 = -o.epMur - 0.02, z1 = o.ep / 2 + 0.02, prof = z1 - z0, zc = (z0 + z1) / 2, e = 0.01;
		const gs = [];
		for (const s of [-1, 1]) gs.push(new THREE.PlaneGeometry(prof, hr).rotateY(-s * Math.PI / 2).translate(s * (r - e), hr / 2, zc));
		if (o.arc) {
			const a = new THREE.CylinderGeometry(r - e, r - e, prof, 18, 1, true, -Math.PI / 2, Math.PI);
			gs.push(a.rotateX(-Math.PI / 2).translate(0, hr, zc));
		} else gs.push(new THREE.PlaneGeometry(l, prof).rotateX(Math.PI / 2).translate(0, h - e, zc));
		const mur = mergeGeometries(gs.map(x => x.toNonIndexed()));
		const seuil = new THREE.PlaneGeometry(l - 0.02, 2 * demi).rotateX(-Math.PI / 2).translate(0, 0.004, cz).toNonIndexed();
		const M4 = new THREE.Matrix4().compose(o.centre, quat, new THREE.Vector3(1, 1, 1));
		const grp = new THREE.Group(); grp.visible = false;
		for (const [geo, mat] of [[mur, this.matTableau], [seuil, this.matSeuil]]) {
			geo.applyMatrix4(M4); cartographier(geo); geo.computeVertexNormals();
			const m = new THREE.Mesh(geo, mat); m.receiveShadow = true; m.matrixAutoUpdate = false; grp.add(m);
		}
		this.scene.add(grp); o.embrasure = grp;
	}
	basculer(o, depuis) {
		if (!o.ouvrable) return false;
		o.ouverte = !o.ouverte;
		if (o.ouverte) {
			// pousser : le vantail s'ecarte du visiteur
			const cote = depuis ? Math.sign(depuis.clone().sub(o.centre).dot(o.n)) || 1 : 1;
			o.sensOuverture = cote;
		}
		o.cible = o.ouverte ? 1 : 0;
		return true;
	}
	// porte visee (rayon) ou la plus proche devant le visiteur
	viser(rayon, max = 7) {
		const objs = this.liste.flatMap(o => o.groupe.visible ? o.vantaux.map(v => v.pivot.children[0]) : []);
		const r = new THREE.Raycaster(rayon.origin, rayon.direction, 0, max);
		const h = r.intersectObjects(objs, false)[0];
		return h ? h.object.userData.porte : null;
	}
	proche(p, dir, max = 3.2) {
		let best = null, bd = max;
		for (const o of this.liste) {
			if (!o.ouvrable || !o.groupe.visible) continue;
			const c = o.centre.clone().add(new THREE.Vector3(0, 1.0, 0));
			if (o.fondInt) { const L = new THREE.Line3(c.clone(), o.fondInt.clone().add(new THREE.Vector3(0, 1.0, 0))); L.closestPointToPoint(p, true, c); }
			const d = c.distanceTo(p); if (d > bd) continue;
			const v = c.sub(p).normalize(); if (v.dot(dir) < 0.25) continue;
			best = o; bd = d;
		}
		return best;
	}
	maj(dt, cam, salleActive) {
		const p = cam.position; this.tunnels.length = 0;
		for (const o of this.liste) {
			const d = o.centre.distanceTo(p);
			o.groupe.visible = d < (o.exterieure ? 220 : 80) && (o.exterieure || salleActive === o.interne);
			if (o.angle !== o.cible) {
				const v = dt / 0.8; o.angle = o.cible > o.angle ? Math.min(o.angle + v, 1) : Math.max(o.angle - v, 0);
				const e = o.angle * o.angle * (3 - 2 * o.angle);
				for (const { pivot, cote } of o.vantaux) pivot.rotation.y = cote * (o.sensOuverture || 1) * e * THREE.MathUtils.degToRad(96);
			}
			if (o.passage && o.angle > 0.02) this.tunnels.push({ o, d });
			if (o.embrasure) o.embrasure.visible = o.passage && o.angle > 0.02 && d < 120;
		}
		this.tunnels.sort((a, b) => a.d - b.d);
		const T = U.uTunnels.value; let k = 0;
		for (const { o } of this.tunnels) { if (k >= 4) break; T[k++].copy(o.tunnel); }
		U.uNbTunnels.value = k;
	}
	// collisions : triangles exterieurs ignores dans le tunnel, mais jamais au niveau du seuil ou dessous
	ignorerTunnel(p) {
		const o = this.dansTunnel(p, 0.02);
		return !!o && p.y > o.centre.y + 0.02;
	}
	// le point est-il dans le tunnel d'une porte ouverte (repere du site)
	dansTunnel(p, marge = 0) {
		const q = new THREE.Vector3();
		for (const { o } of this.tunnels) {
			q.copy(p).applyMatrix4(o.tunnel);
			if (Math.abs(q.x) < 1 + marge && Math.abs(q.y) < 1 + marge && Math.abs(q.z) < 1 + marge) return o;
		}
		return null;
	}
}

function cartographierPorte(g) {
	// planches verticales : u = hauteur, v = largeur (le bois de web_textures.py a ses lames selon u)
	const p = g.attributes.position, uv = new Float32Array(p.count * 2);
	for (let i = 0; i < p.count; i++) { uv[i * 2] = p.getY(i); uv[i * 2 + 1] = p.getX(i) + p.getZ(i); }
	g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
	g.computeVertexNormals();
}

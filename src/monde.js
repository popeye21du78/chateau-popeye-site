// Le monde exterieur : ciel, soleil et ombres, terrain, eau, cascade, forets, chateau.
// Repere : spec.py est en Z vers le haut (x est, y nord) ; le site est en Y vers le haut : (x, z, -y).
import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { toCreasedNormals, mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';
import { binaire } from './outils.js';
import { TEX, U, patcher, cartographier, materiauExterieur, FRAG_DECL, FRAG_BRUME } from './materiaux.js';

export const S2T = (x, y, z) => new THREE.Vector3(x, z, -y);

// ------------------------------------------------------------------ ciel et soleil
// ciel de maquette.py : degrade orange (horizon) -> bleu (45 % vers le zenith), intensite 0,9 ; halo leger autour du soleil
export function creerCiel(renderer, scene, versSoleil, q) {
	const mat = new THREE.ShaderMaterial({
		side: THREE.BackSide, depthWrite: false,
		uniforms: { uSoleil: { value: versSoleil.clone().normalize() }, uSol: { value: 0 } },
		vertexShader: 'varying vec3 vDir; void main() { vDir = normalize( position ); gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }',
		fragmentShader: `varying vec3 vDir; uniform vec3 uSoleil; uniform float uSol;
			void main() {
				vec3 d = normalize( vDir );
				float t = clamp( d.y / 0.45, 0.0, 1.0 );
				vec3 c = mix( vec3( 1.0, 0.62, 0.36 ), vec3( 0.22, 0.34, 0.60 ), t ) * 0.9;
				float s = max( dot( d, uSoleil ), 0.0 );
				c += vec3( 1.0, 0.70, 0.42 ) * ( 0.35 * pow( s, 24.0 ) + 1.4 * pow( s, 400.0 ) ) + vec3( 1.0, 0.9, 0.75 ) * 30.0 * smoothstep( 0.99996, 0.99999, s );
				if ( uSol > 0.5 ) c = mix( c, vec3( 0.11, 0.095, 0.07 ), smoothstep( 0.02, -0.08, d.y ) );
				gl_FragColor = vec4( c, 1.0 );
			}`,
	});
	const sc = new THREE.Scene(); sc.add(new THREE.Mesh(new THREE.SphereGeometry(100, 64, 32), mat));
	const rt = new THREE.WebGLCubeRenderTarget(q.ciel, { type: THREE.HalfFloatType, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
	new THREE.CubeCamera(1, 1000, rt).update(renderer, sc);
	scene.background = rt.texture;
	const pm = new THREE.PMREMGenerator(renderer);
	mat.uniforms.uSoleil.value.set(0, -1, 0);       // l'eclairage du ciel ne compte pas le soleil (c'est la lampe)
	mat.uniforms.uSol.value = 1;                    // ni le ciel sous l'horizon : le sol le cache
	scene.environment = pm.fromScene(sc, 0, 1, 1000).texture;
	pm.dispose();
	U.uCiel.value = rt.texture;
	return rt.texture;
}

export class Soleil {
	constructor(scene, versSoleil, q) {
		this.dir = versSoleil.clone().normalize();
		const l = this.lumiere = new THREE.DirectionalLight(new THREE.Color(1.0, 0.76, 0.52), 4.5);
		l.castShadow = true;
		l.shadow.mapSize.set(q.ombre, q.ombre);
		l.shadow.bias = -0.00015;
		l.shadow.radius = q.mobile ? 1.5 : 2;      // bords d'ombre adoucis (5 echantillons quel que soit le rayon)
		const c = l.shadow.camera; c.near = 1; c.far = 7000;
		scene.add(l, l.target);
		this.R = 200; this.taille = q.ombre;
		this._d = new THREE.Vector3(); this._r = new THREE.Vector3(); this._h = new THREE.Vector3(); this._f = new THREE.Vector3();
	}
	// centre et demi-cote de la zone ombree ; recalage au texel pour eviter le scintillement
	maj(centre, R) {
		const l = this.lumiere, c = l.shadow.camera;
		const f = this._f.copy(this.dir).negate();
		const r = this._r.crossVectors(f, new THREE.Vector3(0, 1, 0)).normalize();
		const h = this._h.crossVectors(r, f).normalize();
		const tex = 2 * R / this.taille;
		const p = this._d.copy(centre);
		const a = p.dot(r), b = p.dot(h);
		p.addScaledVector(r, Math.round(a / tex) * tex - a).addScaledVector(h, Math.round(b / tex) * tex - b);
		l.target.position.copy(p); l.position.copy(p).addScaledVector(this.dir, 3500);
		if (Math.abs(R - this.R) > 1e-3 || c.right !== R) {
			c.left = -R; c.right = R; c.top = R; c.bottom = -R; c.updateProjectionMatrix(); this.R = R;
		}
		l.shadow.normalBias = tex * 1.2;
	}
}

// ------------------------------------------------------------------ terrain (grille exacte de la maquette)
export class Terrain {
	constructor(buf, q) {
		const dv = new DataView(buf); const nx = dv.getUint32(0, true), ny = dv.getUint32(4, true); let o = 8;
		this.nx = nx; this.ny = ny;
		this.xs = new Float32Array(buf, o, nx); o += 4 * nx;
		this.ys = new Float32Array(buf, o, ny); o += 4 * ny;
		this.H = new Float32Array(buf, o, nx * ny); o += 4 * nx * ny;
		this.COL = new Uint8Array(buf, o, nx * ny * 3); o += nx * ny * 3;
		this.Z = new Uint8Array(buf, o, nx * ny);
		this.q = q;
		this.normales();
	}
	static idx(a, v) {
		let lo = 0, hi = a.length - 1;
		if (v <= a[0]) return 0; if (v >= a[hi]) return hi - 1;
		while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= v) lo = m; else hi = m; }
		return lo;
	}
	// hauteur exacte du maillage (meme diagonale que les triangles) ; x, y dans le repere de spec.py
	hauteur(x, y) {
		const { xs, ys, H, nx } = this;
		const i = Terrain.idx(xs, x), j = Terrain.idx(ys, y);
		const fx = Math.min(Math.max((x - xs[i]) / (xs[i + 1] - xs[i]), 0), 1), fy = Math.min(Math.max((y - ys[j]) / (ys[j + 1] - ys[j]), 0), 1);
		const ha = H[j * nx + i], hb = H[j * nx + i + 1], hc = H[(j + 1) * nx + i + 1], hd = H[(j + 1) * nx + i];
		return fx >= fy ? ha + fx * (hb - ha) + fy * (hc - hb) : ha + fy * (hd - ha) + fx * (hc - hd);
	}
	hauteurT(X, Z) { return this.hauteur(X, -Z); }
	zone(x, y) { const i = Terrain.idx(this.xs, x), j = Terrain.idx(this.ys, y); return this.Z[j * this.nx + i]; }
	normales() {
		const { xs, ys, H, nx, ny } = this; const N = this.N = new Float32Array(nx * ny * 3);
		for (let j = 0; j < ny; j++) {
			const j0 = Math.max(j - 1, 0), j1 = Math.min(j + 1, ny - 1);
			for (let i = 0; i < nx; i++) {
				const i0 = Math.max(i - 1, 0), i1 = Math.min(i + 1, nx - 1);
				const gx = (H[j * nx + i1] - H[j * nx + i0]) / (xs[i1] - xs[i0]);
				const gy = (H[j1 * nx + i] - H[j0 * nx + i]) / (ys[j1] - ys[j0]);
				const L = Math.hypot(gx, 1, gy); const k = (j * nx + i) * 3;
				N[k] = -gx / L; N[k + 1] = 1 / L; N[k + 2] = gy / L;
			}
		}
	}
	construire(scene) {
		const C = 64; this.morceaux = [];
		this.mat = materiauTerrain();
		for (let j0 = 0; j0 < this.ny - 1; j0 += C) for (let i0 = 0; i0 < this.nx - 1; i0 += C) {
			const i1 = Math.min(i0 + C, this.nx - 1), j1 = Math.min(j0 + C, this.ny - 1);
			const m = new THREE.Mesh(undefined, this.mat);
			m.receiveShadow = true; m.castShadow = true; m.matrixAutoUpdate = false;
			const bmin = new THREE.Vector3(this.xs[i0], -1e9, -this.ys[j1]), bmax = new THREE.Vector3(this.xs[i1], 1e9, -this.ys[j0]);
			let hmin = 1e9, hmax = -1e9;
			for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) { const h = this.H[j * this.nx + i]; hmin = Math.min(hmin, h); hmax = Math.max(hmax, h); }
			bmin.y = hmin; bmax.y = hmax;
			const cell = Math.max((this.xs[i1] - this.xs[i0]) / (i1 - i0), (this.ys[j1] - this.ys[j0]) / (j1 - j0));
			const mo = { i0, i1, j0, j1, mesh: m, boite: new THREE.Box3(bmin, bmax), cell, lods: new Map(), pas: 0 };
			this.morceaux.push(mo); scene.add(m);
			this.lod(mo, 16);
		}
	}
	geometrie(mo, s) {
		const { xs, ys, H, N, COL, Z, nx } = this;
		const I = [], J = [];
		for (let i = mo.i0; i < mo.i1; i += s) I.push(i); I.push(mo.i1);
		for (let j = mo.j0; j < mo.j1; j += s) J.push(j); J.push(mo.j1);
		const gw = I.length, gh = J.length, nb = gw * gh, bord = 2 * (gw + gh);
		const pos = new Float32Array((nb + bord) * 3), nor = new Float32Array((nb + bord) * 3), col = new Uint8Array((nb + bord) * 3), zo = new Uint8Array((nb + bord) * 4);
		const poser = (v, i, j, dy) => {
			const k = j * nx + i;
			pos[v * 3] = xs[i]; pos[v * 3 + 1] = H[k] - dy; pos[v * 3 + 2] = -ys[j];
			nor[v * 3] = N[k * 3]; nor[v * 3 + 1] = N[k * 3 + 1]; nor[v * 3 + 2] = N[k * 3 + 2];
			col[v * 3] = COL[k * 3]; col[v * 3 + 1] = COL[k * 3 + 1]; col[v * 3 + 2] = COL[k * 3 + 2];
			const z = Z[k]; if (z >= 1 && z <= 4) zo[v * 4 + z - 1] = 255;
		};
		for (let b = 0; b < gh; b++) for (let a = 0; a < gw; a++) poser(b * gw + a, I[a], J[b], 0);
		const idx = [];
		for (let b = 0; b < gh - 1; b++) for (let a = 0; a < gw - 1; a++) {
			const p = b * gw + a, q = p + 1, r = p + gw + 1, t = p + gw;
			idx.push(p, q, r, p, r, t);
		}
		// jupes : cachent les fissures entre morceaux de finesse differente
		const prof = mo.cell * s * 1.5 + 2; let v = nb;
		const jupe = (liste) => {
			const d0 = v;
			for (const [a, b] of liste) poser(v++, I[a], J[b], prof);
			for (let k = 0; k < liste.length - 1; k++) {
				const [a0, b0] = liste[k], [a1, b1] = liste[k + 1];
				const p = b0 * gw + a0, q = b1 * gw + a1, r = d0 + k + 1, t = d0 + k;
				idx.push(p, q, r, p, r, t, p, r, q, p, t, r);
			}
		};
		jupe(I.map((_, a) => [a, 0])); jupe(I.map((_, a) => [a, gh - 1])); jupe(J.map((_, b) => [0, b])); jupe(J.map((_, b) => [gw - 1, b]));
		const g = new THREE.BufferGeometry();
		g.setAttribute('position', new THREE.BufferAttribute(pos.subarray(0, v * 3), 3));
		g.setAttribute('normal', new THREE.BufferAttribute(nor.subarray(0, v * 3), 3));
		g.setAttribute('couleur', new THREE.BufferAttribute(col.subarray(0, v * 3), 3, true));
		g.setAttribute('zone', new THREE.BufferAttribute(zo.subarray(0, v * 4), 4, true));
		g.setIndex(idx);
		g.boundingBox = mo.boite.clone(); g.boundingBox.min.y -= prof;
		g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
		return g;
	}
	lod(mo, s) {
		if (mo.pas === s) return;
		let g = mo.lods.get(s); if (!g) { g = this.geometrie(mo, s); mo.lods.set(s, g); }
		mo.mesh.geometry = g; mo.pas = s;
	}
	maj(cam) {
		const tau = this.q.mobile ? 0.016 : 0.009, p = cam.position;
		for (const mo of this.morceaux) {
			const d = Math.max(mo.boite.distanceToPoint(p), 1);
			let s = 1; while (s < 16 && s * 2 * mo.cell < tau * d) s *= 2;
			this.lod(mo, s);
		}
	}
}

function materiauTerrain() {
	const m = new THREE.MeshStandardMaterial({ roughness: 0.96, metalness: 0, envMapIntensity: 0.75 });
	const h = TEX.herbe, r = TEX.roche, p = TEX.pave;
	const un = (t) => { const c = t.clone(); c.repeat.set(1, 1); return c; };
	return patcher(m, {
		sol: true,
		uniformes: {
			tHerbe: { value: un(h.map) }, tHerbeN: { value: un(h.normal) }, tRoche: { value: un(r.map) }, tRocheN: { value: un(r.normal) },
			tPave: { value: un(p.map) }, tPaveN: { value: un(p.normal) },
			mHerbe: { value: h.moyenne }, mRoche: { value: r.moyenne }, mPave: { value: p.moyenne },
			eHerbe: { value: 1 / h.taille }, eRoche: { value: 1 / r.taille }, ePave: { value: 1 / p.taille },
		},
		vertDecl: 'attribute vec3 couleur; attribute vec4 zone; varying vec3 vCouleur; varying vec4 vZone; varying vec3 vNormMonde;\n',
		vertCorps: 'vCouleur = couleur * couleur; vZone = zone; vNormMonde = normalize( mat3( modelMatrix ) * objectNormal );\n',
		fragDecl: `uniform sampler2D tHerbe, tHerbeN, tRoche, tRocheN, tPave, tPaveN; uniform vec3 mHerbe, mRoche, mPave; uniform float eHerbe, eRoche, ePave;
varying vec3 vCouleur; varying vec4 vZone; varying vec3 vNormMonde;
float tProche, tRocheP, tPaveP;
`,
		fragCouleur: `
	{
		vec3 wp = vPosMonde; float dist = length( wp - cameraPosition );
		vec3 Nw = normalize( vNormMonde );
		vec2 uvm = vec2( wp.x, - wp.z );
		float sat = ( max( vCouleur.r, max( vCouleur.g, vCouleur.b ) ) - min( vCouleur.r, min( vCouleur.g, vCouleur.b ) ) ) / max( max( vCouleur.r, max( vCouleur.g, vCouleur.b ) ), 1e-4 );
		float pente = 1.0 - Nw.y;
		tRocheP = clamp( vZone.w * smoothstep( 0.08, 0.3, pente ) + smoothstep( 0.35, 0.6, pente ), 0.0, 1.0 );
		tPaveP = vZone.z * ( 1.0 - smoothstep( 0.25, 0.55, sat ) );
		vec3 herbe = texture2D( tHerbe, uvm * eHerbe ).rgb / mHerbe;
		float macro = texture2D( tHerbe, uvm * eHerbe * 0.071 + 0.31 ).g / mHerbe.g;
		herbe *= mix( 1.0, macro, 0.55 );
		vec3 pave = texture2D( tPave, uvm * ePave ).rgb / mPave;
		vec3 an = pow( abs( Nw ), vec3( 4.0 ) ); an /= ( an.x + an.y + an.z );
		vec3 roche = ( texture2D( tRoche, vec2( - wp.z, wp.y ) * eRoche ).rgb * an.x + texture2D( tRoche, uvm * eRoche ).rgb * an.y + texture2D( tRoche, vec2( wp.x, wp.y ) * eRoche ).rgb * an.z ) / mRoche;
		vec3 det = mix( herbe, pave, tPaveP );
		det = mix( det, roche, tRocheP );
		tProche = 1.0 - smoothstep( 250.0, 2600.0, dist );
		det = mix( vec3( dot( det, vec3( 0.3333 ) ) ), det, 0.4 );
		det = mix( vec3( 1.0 ), det, ( 0.2 + 0.45 * tProche ) );
		diffuseColor.rgb = vCouleur * det;
	}
`,
		fragNormale: `
	{
		vec3 Nw = normalize( vNormMonde );
		vec3 wp = vPosMonde; vec2 uvm = vec2( wp.x, - wp.z );
		vec3 nh = texture2D( tHerbeN, uvm * eHerbe ).xyz * 2.0 - 1.0;
		vec3 np = texture2D( tPaveN, uvm * ePave ).xyz * 2.0 - 1.0;
		vec3 nr = texture2D( tRocheN, uvm * eRoche ).xyz * 2.0 - 1.0;
		vec3 tn = normalize( mix( mix( nh, np, tPaveP ), nr, tRocheP ) );
		tn.xy *= tProche;
		vec3 T = normalize( vec3( 1.0, 0.0, 0.0 ) - Nw * Nw.x );
		vec3 B = normalize( vec3( 0.0, 0.0, - 1.0 ) + Nw * Nw.z );
		vec3 nw = normalize( T * tn.x + B * tn.y + Nw * max( tn.z, 0.2 ) );
		normal = normalize( ( viewMatrix * vec4( nw, 0.0 ) ).xyz );
	}
`,
	});
}

// ------------------------------------------------------------------ eau et cascade
export function creerEau(scene, soleil, q) {
	const geo = new THREE.PlaneGeometry(9600, 9600);
	const nrm = TEX.eau.normal.clone(); nrm.wrapS = nrm.wrapT = THREE.RepeatWrapping; nrm.needsUpdate = true;
	let eau;
	if (q.reflets) {
		eau = new Reflector(geo, { textureWidth: q.reflets, textureHeight: Math.round(q.reflets * 0.6), clipBias: 0.002, shader: {
			name: 'EauMiroir',
			uniforms: { color: { value: null }, tDiffuse: { value: null }, textureMatrix: { value: null }, tNormal: { value: nrm }, uCouleur: { value: new THREE.Color(0.012, 0.055, 0.05) }, ...U },
			vertexShader: `uniform mat4 textureMatrix; varying vec4 vUvR; varying vec3 vPosMonde;
				void main() { vUvR = textureMatrix * vec4( position, 1.0 ); vec4 wp = modelMatrix * vec4( position, 1.0 ); vPosMonde = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
			fragmentShader: FRAG_DECL_EAU(),
		} });
		Object.assign(eau.material.uniforms, U);     // uniformes partages (le clonage perd la texture du ciel)
	} else {
		const m = new THREE.ShaderMaterial({
			uniforms: { tNormal: { value: nrm }, uCouleur: { value: new THREE.Color(0.012, 0.055, 0.05) }, ...U },
			vertexShader: `varying vec3 vPosMonde; void main() { vec4 wp = modelMatrix * vec4( position, 1.0 ); vPosMonde = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
			fragmentShader: '#define SANS_REFLET\n' + FRAG_DECL_EAU(),
		});
		eau = new THREE.Mesh(geo, m);
	}
	eau.maj = () => {};
	eau.rotation.x = -Math.PI / 2; eau.position.set(500, 0, 0);
	scene.add(eau);
	return eau;
}
const FRAG_DECL_EAU = () => `
	uniform sampler2D tNormal; uniform vec3 uCouleur;
	#ifndef SANS_REFLET
		uniform sampler2D tDiffuse; varying vec4 vUvR;
	#endif
	${FRAG_DECL}
	void main() {
		vec2 p = vPosMonde.xz;
		vec3 n1 = texture2D( tNormal, p / 37.0 + vec2( uTemps * 0.006, uTemps * 0.0041 ) ).xyz * 2.0 - 1.0;
		vec3 n2 = texture2D( tNormal, p / 9.0 - vec2( uTemps * 0.011, - uTemps * 0.007 ) ).xyz * 2.0 - 1.0;
		vec2 dn = ( n1.xy + n2.xy * 0.5 );
		vec3 rayon = vPosMonde - cameraPosition; float dist = length( rayon );
		float att = 1.0 / ( 1.0 + dist * 0.004 );
		vec3 N = normalize( vec3( dn.x * 0.12 * att, 1.0, dn.y * 0.12 * att ) );
		vec3 Vd = - rayon / dist;
		float ct = clamp( dot( Vd, N ), 0.0, 1.0 );
		float F = 0.02 + 0.98 * pow( 1.0 - ct, 5.0 );
		vec3 Rd = reflect( - Vd, N );
		vec3 ciel = textureLod( uCiel, Rd, 1.0 ).rgb;
		#ifndef SANS_REFLET
			vec4 uv = vUvR; uv.xy += dn * 1.6 * att;
			vec4 r = texture2DProj( tDiffuse, uv );
			vec3 refl = r.rgb;
		#else
			vec3 refl = ciel;
		#endif
		vec3 c = mix( uCouleur * 0.35, refl, F );
		gl_FragColor = vec4( c, 1.0 );
		#include <tonemapping_fragment>
		#include <colorspace_fragment>
		${FRAG_BRUME}
	}
`;

export function creerCascade(scene, c, yb) {
	const w2 = c.largeur / 2, zt = c.z_haut;
	const p = [S2T(c.x - w2, yb - 16, zt), S2T(c.x + w2, yb - 16, zt), S2T(c.x + w2, yb + 1.5, 0.2), S2T(c.x - w2, yb + 1.5, 0.2)];
	const g = new THREE.BufferGeometry().setFromPoints([p[0], p[1], p[2], p[0], p[2], p[3]]);
	g.computeVertexNormals();
	const m = patcher(new THREE.MeshStandardMaterial({ color: new THREE.Color(0.7, 0.72, 0.7), roughness: 0.6, side: THREE.DoubleSide, emissive: new THREE.Color(0.08, 0.07, 0.06) }), {
		fragCouleur: `
	{
		float s = fract( vPosMonde.y * 0.045 + uTemps * 0.9 + sin( vPosMonde.x * 1.7 ) * 0.25 + sin( vPosMonde.x * 0.37 + 1.3 ) * 0.4 );
		float s2 = fract( vPosMonde.y * 0.11 + uTemps * 1.7 + sin( vPosMonde.x * 2.9 ) * 0.2 );
		diffuseColor.rgb *= 0.62 + 0.25 * smoothstep( 0.1, 0.9, s ) + 0.18 * smoothstep( 0.3, 0.7, s2 );
	}
`,
	});
	const mesh = new THREE.Mesh(g, m); mesh.receiveShadow = true;
	scene.add(mesh);
	return mesh;
}

// ------------------------------------------------------------------ forets (instances, par carres de 200 m)
function geoPin(proche) {
	const parts = [];
	const ajout = (g, c0, c1) => {
		g = g.toNonIndexed(); const n = g.attributes.position.count, col = new Float32Array(n * 3);
		for (let i = 0; i < n; i++) { const y = g.attributes.position.getY(i); const t = THREE.MathUtils.clamp(y, 0, 1); const c = c0.clone().lerp(c1, t); col.set([c.r, c.g, c.b], i * 3); }
		g.setAttribute('color', new THREE.BufferAttribute(col, 3)); parts.push(g);
	};
	const tronc = new THREE.Color(0.06, 0.035, 0.02), f0 = new THREE.Color(0.008, 0.02, 0.01), f1 = new THREE.Color(0.02, 0.048, 0.022);
	if (proche) {
		ajout(new THREE.CylinderGeometry(0.06, 0.09, 0.36, 5, 1, true).translate(0, 0.18, 0), tronc, tronc);
		for (const [y0, r, y1] of [[0.24, 1.0, 0.68], [0.44, 0.8, 0.86], [0.62, 0.56, 1.0]])
			ajout(new THREE.ConeGeometry(r, y1 - y0, 9, 1, false).translate(0, (y0 + y1) / 2, 0), f0, f1);
	} else ajout(new THREE.ConeGeometry(0.9, 0.72, 6, 1, true).translate(0, 0.64, 0), f0, f1);
	const g = mergeGeometries(parts); g.computeVertexNormals(); return g;
}
function geoFeuillu(proche) {
	const tronc = new THREE.Color(0.07, 0.045, 0.025), f0 = new THREE.Color(0.015, 0.035, 0.01), f1 = new THREE.Color(0.04, 0.085, 0.022);
	const parts = [];
	const ajout = (g, c0, c1, y0, y1) => {
		g = g.toNonIndexed(); const n = g.attributes.position.count, col = new Float32Array(n * 3);
		for (let i = 0; i < n; i++) { const t = THREE.MathUtils.clamp((g.attributes.position.getY(i) - y0) / (y1 - y0), 0, 1); const c = c0.clone().lerp(c1, t); col.set([c.r, c.g, c.b], i * 3); }
		g.setAttribute('color', new THREE.BufferAttribute(col, 3)); parts.push(g);
	};
	if (proche) {
		ajout(new THREE.CylinderGeometry(0.05, 0.08, 0.5, 5, 1, true).translate(0, 0.25, 0), tronc, tronc, 0, 1);
		const s = new THREE.IcosahedronGeometry(1, 2); const p = s.attributes.position;
		for (let i = 0; i < p.count; i++) {
			const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
			const k = 1 + 0.16 * Math.sin(x * 5.1 + z * 3.7) * Math.cos(y * 4.3 - x * 2.1) + 0.08 * Math.sin(z * 9.3 + y * 7.7);
			p.setXYZ(i, x * k, y * k * 0.4 + 0.62, z * k);
		}
		ajout(s, f0, f1, 0.25, 1.0);
	} else {
		const s = new THREE.OctahedronGeometry(1, 0); s.scale(1, 0.38, 1); s.translate(0, 0.62, 0); ajout(s, f0, f1, 0.25, 1.0);
	}
	const g = mergeGeometries(parts); g.computeVertexNormals(); return g;
}

export class Foret {
	constructor(buf, scene, q) {
		const n = new Uint32Array(buf, 0, 1)[0]; const A = new Float32Array(buf, 4, n * 6);
		this.q = q; const T = 200;
		// tri par carre de 200 m et par essence
		const cles = new Map();
		for (let i = 0; i < n; i++) {
			const x = A[i * 6], y = A[i * 6 + 1], k = A[i * 6 + 5] > 0.5 ? 1 : 0;
			const c = `${Math.floor(x / T)},${Math.floor(y / T)}`;
			let e = cles.get(c); if (!e) { e = { cx: (Math.floor(x / T) + 0.5) * T, cy: (Math.floor(y / T) + 0.5) * T, l: [[], []] }; cles.set(c, e); }
			e.l[k].push(i);
		}
		this.carres = [...cles.values()];
		this.mats = [null, null]; this.cols = [null, null];
		const m4 = new THREE.Matrix4(), qu = new THREE.Quaternion(), ax = new THREE.Vector3(0, 1, 0), v = new THREE.Vector3(), sc = new THREE.Vector3(), co = new THREE.Color();
		for (let k = 0; k < 2; k++) {
			const tot = this.carres.reduce((s, c) => s + c.l[k].length, 0);
			const M = this.mats[k] = new Float32Array(tot * 16), C = this.cols[k] = new Float32Array(tot * 3);
			let o = 0;
			for (const c of this.carres) {
				c[k] = { debut: o, nb: c.l[k].length };
				for (const i of c.l[k]) {
					const x = A[i * 6], y = A[i * 6 + 1], z = A[i * 6 + 2], h = A[i * 6 + 3], r = A[i * 6 + 4];
					const hs = Math.sin(i * 12.9898) * 43758.5453; const ha = hs - Math.floor(hs);
					qu.setFromAxisAngle(ax, ha * Math.PI * 2);
					m4.compose(v.set(x, z - 0.3, -y), qu, sc.set(r, h, r)); m4.toArray(M, o * 16);
					const t = 0.78 + 0.44 * ((ha * 7.31) % 1);
					co.setRGB(t, t * (0.92 + 0.16 * ((ha * 3.7) % 1)), t); co.toArray(C, o * 3);
					o++;
				}
			}
		}
		for (const c of this.carres) delete c.l;
		const mat = patcher(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, envMapIntensity: 0.4 }), {});
		const cree = (geo, k, ombre) => {
			const cap = this.mats[k].length / 16;
			const im = new THREE.InstancedMesh(geo, mat, Math.max(cap, 1));
			im.count = 0; im.frustumCulled = false; im.castShadow = ombre; im.receiveShadow = true;
			im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
			im.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(Math.max(cap, 1) * 3), 3); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
			scene.add(im); return im;
		};
		this.proches = [cree(geoPin(true), 0, true), cree(geoFeuillu(true), 1, true)];
		this.loin = [cree(geoPin(false), 0, false), cree(geoFeuillu(false), 1, false)];
		this.dernier = [new THREE.Vector3(1e9, 0, 0), new THREE.Vector3(1e9, 0, 0)];
	}
	remplir(ims, filtre) {
		for (let k = 0; k < 2; k++) {
			const im = ims[k], M = this.mats[k], C = this.cols[k]; let o = 0;
			for (const c of this.carres) {
				if (!filtre(c)) continue;
				const { debut, nb } = c[k]; if (!nb) continue;
				im.instanceMatrix.array.set(M.subarray(debut * 16, (debut + nb) * 16), o * 16);
				im.instanceColor.array.set(C.subarray(debut * 3, (debut + nb) * 3), o * 3);
				o += nb;
			}
			im.count = o;
			im.instanceMatrix.clearUpdateRanges(); im.instanceMatrix.addUpdateRange(0, o * 16); im.instanceMatrix.needsUpdate = true;
			im.instanceColor.clearUpdateRanges(); im.instanceColor.addUpdateRange(0, o * 3); im.instanceColor.needsUpdate = true;
		}
	}
	maj(p) {
		const Dn = this.q.mobile ? 300 : 520, Df = this.q.mobile ? 2000 : 3400;
		const x = p.x, y = -p.z;
		const d = (c) => Math.max(Math.hypot(c.cx - x, c.cy - y) - 141, 0);
		if (this.dernier[0].distanceTo(p) > 25) {
			this.dernier[0].copy(p); this.remplir(this.proches, c => d(c) < Dn);
		}
		if (this.dernier[1].distanceTo(p) > 120) {
			this.dernier[1].copy(p); this.remplir(this.loin, c => { const e = d(c); return e >= Dn && e < Df; });
			this.dernier[0].set(1e9, 0, 0); this.maj(p);
		}
	}
}

// ------------------------------------------------------------------ chateau
export async function chargerGLB(url, suivi, taille) {
	const l = new GLTFLoader();      // GLB quantifies (KHR_mesh_quantization) : pas de decodeur WebAssembly
	const g = await l.parseAsync(await binaire(url, suivi, taille), '');      // GLB publie en base64 (.glb.txt)
	g.scene.updateMatrixWorld(true);
	const out = [];
	g.scene.traverse(o => {
		if (!o.isMesh) return;
		const src = o.geometry, pa = src.attributes.position, n = pa.count, pos = new Float32Array(n * 3), v = new THREE.Vector3();
		for (let i = 0; i < n; i++) { v.fromBufferAttribute(pa, i).applyMatrix4(o.matrixWorld); pos[i * 3] = v.x; pos[i * 3 + 1] = v.y; pos[i * 3 + 2] = v.z; }
		const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
		if (src.index) geo.setIndex(new THREE.BufferAttribute(Uint32Array.from(src.index.array), 1));
		const nom = [o.name, o.parent?.name].find(n => n && (n.startsWith('chateau_') || n.includes('__'))) || o.name || '';
		out.push({ nom, geo });
	});
	return out;
}

export function construireBVH(geos) {
	const g = mergeGeometries(geos.map(x => { const c = new THREE.BufferGeometry(); c.setAttribute('position', x.attributes.position); c.setIndex(x.index); return c; }));
	g.boundsTree = new MeshBVH(g, { maxLeafSize: 8 });
	return g.boundsTree;
}

function separerSols(g) {
	const p = g.attributes.position.array, n = p.length / 9, sol = new Uint8Array(n);
	const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
	let k = 0;
	for (let t = 0; t < n; t++) {
		a.fromArray(p, t * 9); b.fromArray(p, t * 9 + 3).sub(a); c.fromArray(p, t * 9 + 6).sub(a);
		const f = b.cross(c); const L = f.length();
		if (L > 0 && f.y / L > 0.97) { sol[t] = 1; k++; }
	}
	const coupe = (v) => {
		const out = new THREE.BufferGeometry();
		for (const [nom, at] of Object.entries(g.attributes)) {
			const s = at.itemSize * 3, arr = new Float32Array((v ? k : n - k) * s); let o = 0;
			for (let t = 0; t < n; t++) if (sol[t] === v) { arr.set(at.array.subarray(t * s, t * s + s), o); o += s; }
			out.setAttribute(nom, new THREE.BufferAttribute(arr, at.itemSize));
		}
		return out;
	};
	return [coupe(0), coupe(1)];
}

export async function creerChateau(url, scene, suivi, taille) {
	const parts = await chargerGLB(url, suivi, taille);
	const groupe = new THREE.Group(); groupe.name = 'chateau';
	const pourBVH = [];
	for (const { nom, geo } of parts) {
		const code = nom.replace(/^chateau_/, '').replace(/\.\d+$/, '');
		if (code !== 'WATER') pourBVH.push(geo);
		let g = toCreasedNormals(geo, code === 'VEG' || code === 'HEDGE' ? Math.PI / 2 : THREE.MathUtils.degToRad(34));
		cartographier(g);
		// sols de pierre (faces horizontales tournees vers le haut) : dallage plutot qu'appareil de mur
		const morceaux = (code === 'M1' || code === 'M2') ? separerSols(g).map((x, i) => [x, i ? 'SOL' : code]) : [[g, code]];
		for (const [gg, c] of morceaux) {
			const m = new THREE.Mesh(gg, materiauExterieur(c));
			m.name = c; m.castShadow = code !== 'WATER'; m.receiveShadow = true; m.matrixAutoUpdate = false;
			groupe.add(m);
		}
	}
	scene.add(groupe);
	return { groupe, bvh: construireBVH(pourBVH) };
}

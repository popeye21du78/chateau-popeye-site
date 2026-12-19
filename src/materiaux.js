// Materiaux : textures procedurales (web_textures.py), placage architectural, brume et coupes partagees.
import * as THREE from 'three';

export const TEX = {};          // nom -> { map, normal, taille (m), moyenne (Color lineaire) }
export const U = {              // uniformes partages par tous les materiaux patches
	uCiel: { value: null },
	uBrumeA: { value: 0.0001 },
	uBrumeB: { value: 1 / 2500 },
	uBrumeForce: { value: 1.0 },
	uCoupeMin: { value: [new THREE.Vector3(1e9, 1e9, 1e9), new THREE.Vector3(1e9, 1e9, 1e9)] },
	uCoupeMax: { value: [new THREE.Vector3(-1e9, -1e9, -1e9), new THREE.Vector3(-1e9, -1e9, -1e9)] },
	uTunnels: { value: [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Matrix4()] },
	uNbTunnels: { value: 0 },
	uTemps: { value: 0 },
};

const chargeur = new THREE.TextureLoader();

function moyenne(img) {
	const c = document.createElement('canvas'); c.width = c.height = 8;
	const g = c.getContext('2d'); g.drawImage(img, 0, 0, 8, 8);
	const d = g.getImageData(0, 0, 8, 8).data; let r = 0, v = 0, b = 0;
	for (let i = 0; i < d.length; i += 4) { r += d[i]; v += d[i + 1]; b += d[i + 2]; }
	const n = d.length / 4;
	return new THREE.Color().setRGB(r / n / 255, v / n / 255, b / n / 255, THREE.SRGBColorSpace);
}

function charger(url, srgb, aniso) {
	return new Promise((ok, ko) => chargeur.load(url, t => {
		t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = aniso;
		if (srgb) t.colorSpace = THREE.SRGBColorSpace;
		ok(t);
	}, undefined, ko));
}

export async function chargerTextures(base, aniso, progres) {
	const tailles = await (await fetch(base + 'tex/textures.json')).json();
	const noms = Object.keys(tailles);
	let fait = 0;
	await Promise.all(noms.map(async n => {
		const [map, normal] = await Promise.all([n === 'eau' ? null : charger(`${base}tex/${n}.jpg`, true, aniso), charger(`${base}tex/${n}_n.jpg`, false, aniso)]);
		TEX[n] = { map, normal, taille: tailles[n], moyenne: map ? moyenne(map.image) : new THREE.Color(0.5, 0.5, 0.5) };
		progres?.(++fait / noms.length);
	}));
	return TEX;
}

// ------------------------------------------------------------------ placage architectural
// Coordonnees de texture par face, en metres : faces horizontales (x, -z) ; murs et pentes : u horizontal le long
// de la face, v selon la ligne de plus grande pente (verticale pour un mur). Les assises restent horizontales et
// continues autour des tours ; les joints verticaux tombent aux aretes des facettes. Tangentes fournies pour le relief.
export function cartographier(geo) {
	const p = geo.attributes.position.array, n = p.length / 3;
	const uv = new Float32Array(n * 2), tg = new Float32Array(n * 4);
	const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), e1 = new THREE.Vector3(), e2 = new THREE.Vector3();
	const fn = new THREE.Vector3(), T = new THREE.Vector3(), B = new THREE.Vector3(), X = new THREE.Vector3(), haut = new THREE.Vector3(0, 1, 0);
	for (let i = 0; i < n; i += 3) {
		a.fromArray(p, i * 3); b.fromArray(p, i * 3 + 3); c.fromArray(p, i * 3 + 6);
		fn.crossVectors(e1.subVectors(b, a), e2.subVectors(c, a));
		const L = fn.length(); if (L < 1e-12) fn.set(0, 1, 0); else fn.multiplyScalar(1 / L);
		if (Math.abs(fn.y) > 0.97) { T.set(1, 0, 0); B.set(0, 0, -1); }
		else { T.crossVectors(haut, fn).normalize(); B.crossVectors(fn, T).normalize(); }
		const w = X.crossVectors(fn, T).dot(B) >= 0 ? 1 : -1;
		for (let k = 0; k < 3; k++) {
			const q = (i + k) * 3;
			const x = p[q], y = p[q + 1], z = p[q + 2];
			uv[(i + k) * 2] = x * T.x + y * T.y + z * T.z;
			uv[(i + k) * 2 + 1] = x * B.x + y * B.y + z * B.z;
			tg.set([T.x, T.y, T.z, w], (i + k) * 4);
		}
	}
	geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
	geo.setAttribute('tangent', new THREE.BufferAttribute(tg, 4));
	return geo;
}

// ------------------------------------------------------------------ patch commun (brume, coupes, soleil)
// options : coupe (discard dans les volumes de coupe, pour le chateau exterieur), salle (discard hors de la piece
// sauf tunnels, pour les interieurs vus du dehors), sansSoleil (interieurs : la lumiere vient des lampes), sol (terrain)
export const VERT_DECL = 'varying vec3 vPosMonde;\n';
const VERT_CORPS = `
	{
		vec4 pm = vec4( transformed, 1.0 );
		#ifdef USE_INSTANCING
			pm = instanceMatrix * pm;
		#endif
		vPosMonde = ( modelMatrix * pm ).xyz;
	}
`;
export const FRAG_DECL = `
varying vec3 vPosMonde;
uniform samplerCube uCiel;
uniform float uBrumeA, uBrumeB, uBrumeForce, uTemps;
uniform vec3 uCoupeMin[2], uCoupeMax[2];
uniform mat4 uTunnels[4];
uniform int uNbTunnels;
bool dansTunnel( vec3 p ) {
	for ( int i = 0; i < 4; i ++ ) {
		if ( i >= uNbTunnels ) break;
		vec3 q = ( uTunnels[ i ] * vec4( p, 1.0 ) ).xyz;
		if ( all( lessThan( abs( q ), vec3( 1.0 ) ) ) ) return true;
	}
	return false;
}
bool dansCoupe( vec3 p ) {
	for ( int i = 0; i < 2; i ++ ) if ( all( greaterThan( p, uCoupeMin[ i ] ) ) && all( lessThan( p, uCoupeMax[ i ] ) ) ) return true;
	return false;
}
`;
export const FRAG_BRUME = `
	{
		vec3 rayon = vPosMonde - cameraPosition; float d = length( rayon ); vec3 dir = rayon / max( d, 1e-3 );
		float ry = dir.y; float h0 = max( cameraPosition.y, -20.0 ); float b = uBrumeB;
		float q = abs( ry * b * d ) < 1e-4 ? d : ( 1.0 - exp( - d * ry * b ) ) / ( ry * b );
		float f = 1.0 - exp( - uBrumeA * exp( - h0 * b ) * q * uBrumeForce );
		vec3 dc = normalize( vec3( dir.x, max( dir.y, 0.0 ) * 0.35 + 0.015, dir.z ) );
		vec3 coul = textureLod( uCiel, dc, 3.0 ).rgb;
		#ifdef TONE_MAPPING
			coul = toneMapping( coul );
		#endif
		coul = linearToOutputTexel( vec4( coul, 1.0 ) ).rgb;
		gl_FragColor.rgb = mix( gl_FragColor.rgb, coul, clamp( f, 0.0, 1.0 ) );
	}
`;

export function patcher(mat, opts = {}) {
	const cle = JSON.stringify({ ...opts, uniformes: undefined });
	mat.customProgramCacheKey = () => cle;
	const avant = mat.onBeforeCompile;
	mat.onBeforeCompile = (sh, r) => {
		Object.assign(sh.uniforms, U);
		if (opts.uniformes) Object.assign(sh.uniforms, opts.uniformes);
		sh.vertexShader = VERT_DECL + (opts.vertDecl || '') + sh.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\n' + VERT_CORPS + (opts.vertCorps || ''));
		let f = FRAG_DECL + (opts.fragDecl || '') + sh.fragmentShader;
		let debut = '';
		if (opts.coupe) debut += 'if ( dansCoupe( vPosMonde ) || dansTunnel( vPosMonde ) ) discard;\n';
		if (opts.salle) debut += 'if ( uSalleClip > 0.5 && !dansSalle( vPosMonde ) && !dansTunnel( vPosMonde ) ) discard;\n';
		f = f.replace('void main() {', 'void main() {\n' + debut);
		if (opts.sansSoleil) {
			f = f.replace('#include <lights_fragment_begin>', THREE.ShaderChunk.lights_fragment_begin.replace(
				'getDirectionalLightInfo( directionalLight, directLight );', 'getDirectionalLightInfo( directionalLight, directLight ); directLight.color *= 0.0;'));
		}
		if (mat.userData.doux) {
			Object.assign(sh.uniforms, mat.userData.doux);
			f = 'uniform vec3 uMoy; uniform float uContraste, uChroma;\n' + f.replace('#include <map_fragment>', MAP_DOUX);
		}
		if (opts.fragCouleur) f = f.replace('#include <color_fragment>', '#include <color_fragment>\n' + opts.fragCouleur);
		if (opts.fragNormale) f = f.replace('#include <normal_fragment_maps>', opts.fragNormale);
		if (opts.fragEmissif) f = f.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n' + opts.fragEmissif);
		f = f.replace('#include <fog_fragment>', opts.sansBrume ? '' : FRAG_BRUME);
		sh.fragmentShader = f;
		avant?.(sh, r);
	};
	return mat;
}

// ------------------------------------------------------------------ materiaux du chateau (couleurs de maquette.py)
const lin = (r, g, b) => new THREE.Color(r, g, b);
const EXT = {
	M1: { tex: 'pierre', c: lin(0.34, 0.33, 0.30), r: 0.88 },
	M2: { tex: 'pierre', c: lin(0.25, 0.24, 0.22), r: 0.9, ech: 0.8 },
	M3: { tex: 'roche', c: lin(0.27, 0.25, 0.21), r: 0.92, ech: 0.5 },
	M4: { tex: 'ardoise', c: lin(0.055, 0.068, 0.09), r: 0.55 },
	M5: { tex: 'bois', c: lin(0.10, 0.06, 0.035), r: 0.8 },
	M7: { tex: 'enduit', c: lin(0.45, 0.03, 0.03), r: 0.85 },
	WIN: { c: lin(0.03, 0.04, 0.05), r: 0.14, em: lin(1.0, 0.55, 0.2), ei: 0.07 },    // verre sombre, faible lueur chaude
	SOL: { tex: 'pave', c: lin(0.34, 0.33, 0.30), r: 0.85, contraste: 0.5 },
	DARK: { c: lin(0.004, 0.004, 0.004), r: 1.0 },
	VEG: { tex: 'herbe', c: lin(0.035, 0.08, 0.02), r: 0.9, ech: 0.5 },
	HEDGE: { tex: 'herbe', c: lin(0.025, 0.06, 0.015), r: 0.9, ech: 0.4 },
	WATER: { c: lin(0.012, 0.055, 0.05), r: 0.06 },
};
const INT = {
	MUR: { tex: 'enduit', c: lin(0.86, 0.85, 0.82), r: 0.9 },
	PLAFOND: { tex: 'enduit', c: lin(0.80, 0.78, 0.74), r: 0.9 },
	SOL: { tex: 'pave', c: lin(0.74, 0.72, 0.68), r: 0.8 },
	PIERRE: { tex: 'pierre', c: lin(0.80, 0.79, 0.76), r: 0.85, ech: 0.5 },
	BOIS: { tex: 'bois', c: lin(0.72, 0.56, 0.37), r: 0.7 },
	CHARPENTE: { tex: 'bois', c: lin(0.55, 0.40, 0.25), r: 0.75 },
	TEXT: { tex: 'enduit', c: lin(0.50, 0.13, 0.10), r: 0.95, ech: 0.3 },
	FER: { c: lin(0.10, 0.10, 0.11), r: 0.45, m: 0.8 },
	NOIR: { c: lin(0.03, 0.03, 0.03), r: 1.0 },
};

function standard(def, env) {
	const m = new THREE.MeshStandardMaterial({ color: def.c.clone(), roughness: def.r, metalness: def.m || 0, envMapIntensity: env });
	if (def.tex && TEX[def.tex]) {
		const t = TEX[def.tex], s = 1 / (t.taille * (def.ech || 1));
		m.map = t.map.clone(); m.map.repeat.set(s, s); m.map.needsUpdate = true;
		m.normalMap = t.normal.clone(); m.normalMap.repeat.set(s, s); m.normalMap.needsUpdate = true;
		m.normalScale.set(def.relief ?? 0.7, def.relief ?? 0.7);
		// la texture module la couleur de la maquette sans en changer la valeur moyenne
		m.userData.doux = { uMoy: { value: t.moyenne }, uContraste: { value: def.contraste ?? 0.6 }, uChroma: { value: def.chroma ?? 0.3 } };
	}
	if (def.em) { m.emissive = def.em.clone(); m.emissiveIntensity = def.ei; }
	return m;
}
const MAP_DOUX = `
#ifdef USE_MAP
	{
		vec4 tc = texture2D( map, vMapUv );
		vec3 rr = tc.rgb / uMoy;
		float ll = dot( rr, vec3( 0.3333 ) );
		rr = mix( vec3( ll ), rr, uChroma );
		diffuseColor.rgb *= mix( vec3( 1.0 ), rr, uContraste );
	}
#endif
`;

// vitrage au plomb en losanges (maille de 0.42 m) : la vitre se lit comme une fenetre et non comme un aplat
const PLOMB = 'float h_ = vPosMonde.x + vPosMonde.z; vec2 q_ = fract( vec2( h_ + vPosMonde.y, h_ - vPosMonde.y ) / 0.42 ); float plomb_ = 1.0 - step( 0.06, q_.x ) * step( 0.06, q_.y );';
export function materiauExterieur(code) {
	const def = EXT[code] || EXT.M1;
	if (code === 'WIN') return patcher(standard(def, 1.0), { coupe: true, cle: 'vitre',
		fragCouleur: `{ ${PLOMB} diffuseColor.rgb = mix( diffuseColor.rgb, vec3( 0.012 ), plomb_ ); }`,
		fragEmissif: `{ ${PLOMB} totalEmissiveRadiance *= 1.0 - 0.9 * plomb_; }` });
	return patcher(standard(def, 1.0), { coupe: true });
}

export function materiauInterieur(fam, uniformesSalle) {
	const def = INT[fam] || INT.MUR;
	const m = standard(def, 0.3);
	return patcher(m, {
		salle: true, sansSoleil: true, uniformes: uniformesSalle,
		fragDecl: `uniform float uSalleClip; uniform vec4 uSalleRect; uniform vec4 uSalleRond;
bool dansSalle( vec3 p ) {
	if ( uSalleRond.z > 0.0 ) return length( p.xz - uSalleRond.xy ) < uSalleRond.z + 0.03;
	return p.x > uSalleRect.x - 0.03 && p.x < uSalleRect.y + 0.03 && p.z > uSalleRect.z - 0.03 && p.z < uSalleRect.w + 0.03;
}
`,
	});
}

// embrasure des portes de passage (tableaux, arc et seuil) : pierre du chateau, jamais coupee
export function materiauEmbrasure(code = 'M1') {
	const m = standard(EXT[code] || EXT.M1, 1.0); m.side = THREE.DoubleSide;
	return patcher(m, {});
}

export function materiauBois(env = 1.0) {
	return patcher(standard({ tex: 'bois', c: lin(0.16, 0.09, 0.045), r: 0.72 }, env), { coupe: false });
}
export function materiauFer(env = 1.0) {
	return patcher(standard({ c: lin(0.05, 0.05, 0.055), r: 0.4, m: 0.85 }, env), {});
}

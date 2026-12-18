// Petits outils communs : stockage local tolerant (le cadre d'un artefact peut le refuser).
export const stock = {
	lire(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch (_) { return d; } },
	ecrire(k, v) { try { localStorage.setItem(k, v); } catch (_) { /* stockage indisponible : reglage pour cette visite seulement */ } },
};

// Fichier binaire publie en base64 (.txt : l'artefact ne sert ni .glb ni .bin). suivi(fraction) pendant le telechargement ;
// taille : longueur exacte du texte si on la connait (avec la compression du serveur, content-length ne la donne pas).
export async function binaire(url, suivi, taille = 0) {
	const r = await fetch(url); if (!r.ok) throw new Error(url + ' : ' + r.status);
	const total = taille || +r.headers.get('content-length') || 0;
	let octets;
	if (!r.body || !total || !suivi) octets = new Uint8Array(await r.arrayBuffer());
	else {
		const lect = r.body.getReader(), morceaux = []; let n = 0;
		for (;;) { const { done, value } = await lect.read(); if (done) break; morceaux.push(value); n += value.length; suivi(Math.min(n / total, 1)); }
		octets = new Uint8Array(n); let o = 0; for (const m of morceaux) { octets.set(m, o); o += m.length; }
	}
	suivi?.(1);
	const texte = new TextDecoder().decode(octets).trim();
	if (Uint8Array.fromBase64) return Uint8Array.fromBase64(texte).buffer;
	const b = atob(texte), out = new Uint8Array(b.length);
	for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i);
	return out.buffer;
}

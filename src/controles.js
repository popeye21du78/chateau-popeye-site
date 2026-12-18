import { stock } from './outils.js';

// Commandes : joystick sous le pouce gauche, fleches monter / descendre, glisser pour regarder, toucher pour agir.
// Clavier et souris sur ordinateur (positions physiques : ZQSD en AZERTY = WASD en QWERTY).
export class Controles {
	constructor(canvas, joueur, rappels) {
		this.j = joueur; this.r = rappels;          // rappels : { tap(x, y), vol(), action() }
		this.sensi = parseFloat(stock.lire('sensi', '1'));
		this.inverse = stock.lire('inverse') === '1';
		this.actif = true;
		this.joy = { id: null, x0: 0, y0: 0, x: 0, y: 0 };
		this.regards = new Map();                   // pointerId -> { x, y, t0, x0, y0, bouge }
		this.touches = new Set();
		this.dernierHaut = 0;
		this.initJoystick(); this.initRegard(canvas); this.initFleches(); this.initClavier();
	}

	initJoystick() {
		const zone = document.getElementById('zone-joy'), socle = document.getElementById('joy-socle'), bouton = document.getElementById('joy-bouton');
		const R = 58;
		const poser = (x, y) => { socle.style.left = x + 'px'; socle.style.top = y + 'px'; };
		const repos = () => { socle.style.left = 'calc(96px + env(safe-area-inset-left, 0px))'; socle.style.top = '64%'; };
		repos(); addEventListener('resize', repos);
		zone.addEventListener('pointerdown', e => {
			if (this.joy.id !== null) return;
			e.preventDefault(); try { zone.setPointerCapture(e.pointerId); } catch (_) { }
			const b = zone.getBoundingClientRect();
			this.joy = { id: e.pointerId, x0: e.clientX, y0: e.clientY, x: 0, y: 0, bx: b.left, by: b.top };
			poser(e.clientX - b.left, e.clientY - b.top); socle.classList.add('actif');
			bouton.style.transform = '';
		});
		zone.addEventListener('pointermove', e => {
			if (e.pointerId !== this.joy.id) return;
			let dx = e.clientX - this.joy.x0, dy = e.clientY - this.joy.y0;
			const L = Math.hypot(dx, dy);
			if (L > R) {
				// le socle suit le pouce s'il depasse : on ne perd jamais la commande
				const k = (L - R) / L; this.joy.x0 += dx * k; this.joy.y0 += dy * k;
				poser(this.joy.x0 - this.joy.bx, this.joy.y0 - this.joy.by);
				dx = e.clientX - this.joy.x0; dy = e.clientY - this.joy.y0;
			}
			bouton.style.transform = `translate(${dx}px, ${dy}px)`;
			let x = dx / R, y = dy / R; const m = Math.hypot(x, y);
			const mort = 0.1;
			if (m < mort) { x = 0; y = 0; } else { const k = (m - mort) / (1 - mort) / m; x *= k; y *= k; }
			this.joy.x = x; this.joy.y = y;
		});
		const fin = e => {
			if (e.pointerId !== this.joy.id) return;
			this.joy = { id: null, x: 0, y: 0 }; bouton.style.transform = ''; socle.classList.remove('actif'); repos();
		};
		zone.addEventListener('pointerup', fin); zone.addEventListener('pointercancel', fin);
	}

	initRegard(canvas) {
		canvas.addEventListener('pointerdown', e => {
			if (!this.actif) return;
			try { canvas.setPointerCapture(e.pointerId); } catch (_) { }
			this.regards.set(e.pointerId, { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, t0: performance.now(), bouge: false });
		});
		canvas.addEventListener('pointermove', e => {
			const g = this.regards.get(e.pointerId); if (!g) return;
			const dx = e.clientX - g.x, dy = e.clientY - g.y; g.x = e.clientX; g.y = e.clientY;
			if (Math.hypot(e.clientX - g.x0, e.clientY - g.y0) > 9) g.bouge = true;
			if (!this.actif) return;
			// un glissement sur toute la largeur de l'ecran fait un demi-tour
			const k = Math.PI / Math.max(innerWidth, 1) * this.sensi * (e.pointerType === 'mouse' ? 0.9 : 1.15);
			this.j.regarder(dx * k, (this.inverse ? -dy : dy) * k);
		});
		const fin = e => {
			const g = this.regards.get(e.pointerId); if (!g) return;
			this.regards.delete(e.pointerId);
			if (!g.bouge && performance.now() - g.t0 < 350 && e.type === 'pointerup') this.r.tap?.(e.clientX, e.clientY);
		};
		canvas.addEventListener('pointerup', fin); canvas.addEventListener('pointercancel', fin);
		canvas.addEventListener('contextmenu', e => e.preventDefault());
		// iOS : pas de zoom ni de defilement parasite
		document.addEventListener('gesturestart', e => e.preventDefault());
		document.addEventListener('touchmove', e => { if (e.target === canvas || e.target.closest?.('#hud')) e.preventDefault(); }, { passive: false });
	}

	initFleches() {
		const haut = document.getElementById('b-haut'), bas = document.getElementById('b-bas');
		const tenir = (el, cle, appui) => {
			el.addEventListener('pointerdown', e => {
				e.preventDefault(); try { el.setPointerCapture(e.pointerId); } catch (_) { } el.classList.add('appui');
				this[cle] = true; appui?.();
			});
			const fin = () => { el.classList.remove('appui'); this[cle] = false; };
			el.addEventListener('pointerup', fin); el.addEventListener('pointercancel', fin); el.addEventListener('lostpointercapture', fin);
		};
		tenir(haut, 'btnHaut', () => {
			const t = performance.now();
			if (t - this.dernierHaut < 320) { this.r.vol?.(); this.dernierHaut = 0; } else this.dernierHaut = t;
		});
		tenir(bas, 'btnBas');
	}

	initClavier() {
		addEventListener('keydown', e => {
			if (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT') return;
			if (e.repeat) { this.touches.add(e.code); return; }
			this.touches.add(e.code);
			if (!this.actif) return;
			if (e.code === 'KeyF') this.r.vol?.();
			if (e.code === 'KeyE' || e.code === 'Enter') this.r.action?.();
			if (e.code === 'Space') {
				const t = performance.now();
				if (t - this.dernierHaut < 300) { this.r.vol?.(); this.dernierHaut = 0; } else this.dernierHaut = t;
				e.preventDefault();
			}
			if (e.code === 'Escape') this.r.echap?.();
		});
		addEventListener('keyup', e => this.touches.delete(e.code));
		addEventListener('blur', () => this.touches.clear());
	}

	// entree du joueur pour cette image
	lire() {
		const t = this.touches, e = this.j.entree;
		let av = -this.joy.y, la = this.joy.x;
		if (this.actif) {
			const k = (t.has('ShiftLeft') || t.has('ShiftRight')) && !this.j.vol ? 1 : 0.9;
			if (t.has('KeyW') || t.has('ArrowUp')) av += k;
			if (t.has('KeyS') || t.has('ArrowDown')) av -= k;
			if (t.has('KeyA') || t.has('ArrowLeft')) la -= k;
			if (t.has('KeyD') || t.has('ArrowRight')) la += k;
		} else { av = 0; la = 0; }
		e.avance = Math.max(-1, Math.min(1, av)); e.lateral = Math.max(-1, Math.min(1, la));
		e.monter = this.actif && (this.btnHaut || t.has('Space'));
		e.descendre = this.actif && (this.btnBas || t.has('KeyC') || t.has('ControlLeft') || (this.j.vol && (t.has('ShiftLeft') || t.has('ShiftRight'))));
	}
}

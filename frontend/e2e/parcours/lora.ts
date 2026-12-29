/**
 * Aides propres à analyse-lora : le réseau LoRa vu de l'extérieur, et la préparation par l'API.
 * Tous les appels partent d'une page : le navigateur est le seul à joindre l'essai.
 */
import { expect, type Browser, type Locator, type Page } from '@playwright/test';

export const API = process.env.ESSAI_API_URL!;

export interface Reponse { statut: number; corps: any }

async function appeler(page: Page, methode: string, url: string, entetes: Record<string, string>, corps?: unknown): Promise<Reponse> {
  return page.evaluate(async (a) => {
    const r = await fetch(a.url, {
      method: a.methode,
      headers: { 'Content-Type': 'application/json', ...a.entetes },
      body: a.corps === undefined ? undefined : JSON.stringify(a.corps),
    });
    const texte = await r.text();
    let lu: unknown = texte;
    try { lu = JSON.parse(texte); } catch { /* réponse sans JSON : rendue en texte */ }
    return { statut: r.status, corps: lu };
  }, { methode, url, entetes, corps });
}

export type Reseau = (url: string, entetes: Record<string, string>, message: unknown) => Promise<Reponse>;

/** Le réseau LoRa : un appelant sans compte ni cookie, qui n'a que l'adresse et la clé qu'on lui donne. */
export async function reseauLora(browser: Browser): Promise<{ envoyer: Reseau; fermer: () => Promise<void> }> {
  const contexte = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await contexte.newPage();
  // Une page de l'API donne la bonne origine ; elle refuse ce visiteur, ce qui prouve qu'il est anonyme.
  const accueil = await page.goto(`${API}api/me/`);
  expect([401, 403]).toContain(accueil!.status());
  return {
    envoyer: (url, entetes, message) => appeler(page, 'POST', url, entetes, message),
    fermer: () => contexte.close(),
  };
}

/** Un uplink tel que The Things Network v3 le livre à un webhook. */
export function uplinkTTN(appareil: string, mesures: Record<string, number>, recu = new Date()): unknown {
  return {
    end_device_ids: { device_id: appareil, application_ids: { application_id: 'parcours' } },
    received_at: recu.toISOString(),
    uplink_message: { f_port: 1, f_cnt: 12, received_at: recu.toISOString(), decoded_payload: mesures },
  };
}

/** Ouvre l'accueil et rend de quoi préparer des données avec le jeton que la page envoie elle-même. */
export async function preparation(page: Page): Promise<(chemin: string, corps: unknown) => Promise<any>> {
  const requete = page.waitForRequest((r) => r.url().startsWith(API) && !!r.headers()['authorization']);
  await page.goto('./');
  const jeton = (await requete).headers()['authorization'];
  return async (chemin, corps) => {
    const r = await appeler(page, 'POST', `${API}api/${chemin}`, { Authorization: jeton }, corps);
    expect(r.statut, `préparation : POST ${chemin} → ${JSON.stringify(r.corps)}`).toBe(201);
    return r.corps;
  };
}

export const slug = (nom: string) => nom.toLowerCase().replace(/[^a-z0-9]+/g, '-');

/**
 * Le champ d'un formulaire d'administration. Les <label> n'y sont pas reliés à leur champ : on passe
 * par le bloc `.form-group` qui contient les deux.
 */
export function champ(page: Page, libelle: string): Locator {
  const motif = new RegExp(`^\\s*${libelle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\*?\\s*$`);
  return page.locator('.form-group').filter({ has: page.locator('label').filter({ hasText: motif }) }).locator('input, select');
}

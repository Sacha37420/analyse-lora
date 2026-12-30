import { expect, test } from '@playwright/test';
import { ouvrir, surveiller, unique } from './outils';
import { API, champ, preparation, reseauLora, slug, uplinkTTN } from './lora';

test('un capteur relié à son webhook reçoit la mesure envoyée par le réseau LoRa, à la valeur exacte', async ({ page, browser }) => {
  const veille = surveiller(page);
  const webhook = unique('Webhook serre');
  const capteur = unique('Serre nord');
  const appareil = slug(unique('eui'));

  await ouvrir(page, 'admin/webhooks');
  await page.getByRole('button', { name: '+ Nouveau webhook' }).click();
  await champ(page, 'Nom').fill(webhook);
  await champ(page, 'Protocole').selectOption({ label: 'The Things Network (TTN v3)' });
  await champ(page, 'Application ID').fill('parcours@ttn');
  await champ(page, 'Région TTN').fill('eu1');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: webhook })).toContainText('The Things Network');

  await ouvrir(page, 'admin/sensors');
  await page.getByRole('button', { name: '+ Nouveau capteur' }).click();
  await champ(page, 'Nom').fill(capteur);
  await champ(page, 'Protocole de connexion').selectOption({ label: 'The Things Network (TTN v3)' });
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  const ligne = page.getByRole('row').filter({ hasText: capteur });
  // L'identifiant court a été déduit du nom.
  await expect(ligne).toContainText(slug(capteur));

  await ligne.getByRole('link', { name: 'Connexion' }).click();
  await page.locator('.webhook-select select').selectOption({ label: webhook });
  await expect(page.getByText(`page du webhook « ${webhook} »`)).toBeVisible();
  await champ(page, 'Device ID').fill(appareil);
  await page.getByRole('button', { name: 'Sauvegarder la configuration' }).click();
  await expect(page.getByText('✓ Enregistré')).toBeVisible();

  // L'adresse et la clé à donner au réseau LoRa sont lues là où l'utilisateur les copie.
  await ouvrir(page, 'admin/webhooks');
  await page.getByRole('row').filter({ hasText: webhook }).getByRole('button', { name: 'Modifier' }).click();
  await expect(page.locator('.sensor-list li').filter({ hasText: capteur })).toContainText(appareil);
  const adresse = (await page.locator('.api-key-card .hint code').first().innerText()).trim();
  const cle = (await page.locator('.api-key-card .key-display code').innerText()).trim();
  expect(adresse).toMatch(/\/api\/webhooks\/\d+\/data\/$/);

  const reseau = await reseauLora(browser);
  const envoi = await reseau.envoyer(new URL(adresse, page.url()).href, { Authorization: `Bearer ${cle}` },
    uplinkTTN(appareil, { temperature: 21.37, humidity: 48 }));
  expect(envoi.statut, JSON.stringify(envoi.corps)).toBe(201);
  await reseau.fermer();

  await ouvrir(page, 'admin/sensors');
  await page.getByRole('row').filter({ hasText: capteur }).getByRole('link', { name: 'Données' }).click();
  for (const passage of ['à la réception', 'après rechargement']) {
    await expect(page.locator('.data-info'), passage).toHaveText(/^\s*1 lectures/);
    const mesure = page.locator('tbody tr');
    await expect(mesure, passage).toHaveCount(1);
    await expect(mesure.getByRole('cell', { name: '21.37', exact: true }), passage).toBeVisible();
    await expect(mesure.getByRole('cell', { name: '48', exact: true }), passage).toBeVisible();
    if (passage === 'à la réception') await page.reload();
  }
  veille.verifier();
});

test('une mesure envoyée avec un mauvais secret ou pour un appareil inconnu est refusée et ne laisse rien', async ({ page, browser }) => {
  const veille = surveiller(page);
  const creer = await preparation(page);
  const appareil = slug(unique('eui'));
  const webhook = await creer('webhooks/', {
    name: unique('Webhook gardé'), protocol: 'ttn', connection_config: { app_id: 'parcours', region: 'eu1' }, is_active: true,
  });
  const nom = unique('Cave');
  const capteur = await creer('sensors/', {
    name: nom, slug: slug(nom), protocol: 'ttn', location: 'interior', is_active: true,
    webhook: webhook.id, connection_config: { device_id: appareil },
  });
  const adresse = `${API}api/webhooks/${webhook.id}/data/`;
  const message = uplinkTTN(appareil, { temperature: 99.9 });

  const reseau = await reseauLora(browser);
  const refus: [string, Record<string, string>][] = [
    ['sans clé', {}],
    ['clé fausse en Bearer', { Authorization: 'Bearer cle-fausse' }],
    ['clé fausse en X-API-Key', { 'X-API-Key': 'cle-fausse' }],
    ['clé d’un capteur au lieu de celle du webhook', { 'X-API-Key': capteur.api_key }],
  ];
  for (const [cas, entetes] of refus) {
    const r = await reseau.envoyer(adresse, entetes, message);
    expect([401, 403], `${cas} → ${r.statut}`).toContain(r.statut);
  }
  const inconnu = await reseau.envoyer(adresse, { 'X-API-Key': webhook.api_key }, uplinkTTN('appareil-inconnu', { temperature: 99.9 }));
  expect(inconnu.statut, 'appareil inconnu').toBe(404);

  await ouvrir(page, `sensors/${capteur.id}/data`);
  await expect(page.getByRole('heading', { name: nom })).toBeVisible();
  await expect(page.getByText('Aucune donnée dans cette plage.')).toBeVisible();

  // Même adresse, même message, bonne clé : c'est bien le secret qui faisait la différence.
  const accepte = await reseau.envoyer(adresse, { 'X-API-Key': webhook.api_key }, message);
  expect(accepte.statut).toBe(201);
  await reseau.fermer();
  await page.reload();
  await expect(page.getByRole('cell', { name: '99.9', exact: true })).toBeVisible();
  veille.verifier();
});

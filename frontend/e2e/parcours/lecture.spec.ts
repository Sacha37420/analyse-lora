import { expect, test } from '@playwright/test';
import { ouvrir, surveiller, unique } from './outils';
import { API, preparation, reseauLora, slug, uplinkTTN } from './lora';

const HEURE = 3_600_000;

test('le tableau de bord donne l’écart exact entre le capteur intérieur et le capteur extérieur', async ({ page, browser }) => {
  const veille = surveiller(page);
  const creer = await preparation(page);
  const groupe = unique('Maison');
  const webhook = await creer('webhooks/', {
    name: groupe, protocol: 'ttn', connection_config: { app_id: 'parcours', region: 'eu1' }, is_active: true,
  });
  const lieux = [
    { nom: unique('Salon'), location: 'interior', eui: slug(unique('eui-int')) },
    { nom: unique('Jardin'), location: 'exterior', eui: slug(unique('eui-ext')) },
  ];
  for (const l of lieux) {
    await creer('sensors/', {
      name: l.nom, slug: slug(l.nom), protocol: 'ttn', location: l.location, is_active: true,
      webhook: webhook.id, connection_config: { device_id: l.eui },
    });
  }
  const [interieur, exterieur] = lieux;

  const reseau = await reseauLora(browser);
  const maintenant = Date.now();
  // Une mesure plus ancienne d'abord : la jauge doit montrer la dernière, pas la première reçue.
  for (const [eui, mesures, age] of [
    [interieur.eui, { temperature: 30, humidity: 10 }, 2 * HEURE],
    [interieur.eui, { temperature: 21.4, humidity: 48 }, 60_000],
    [exterieur.eui, { temperature: 8.9, humidity: 82 }, 60_000],
  ] as const) {
    const r = await reseau.envoyer(`${API}api/webhooks/${webhook.id}/data/`, { 'X-API-Key': webhook.api_key },
      uplinkTTN(eui, mesures, new Date(maintenant - age)));
    expect(r.statut, JSON.stringify(r.corps)).toBe(201);
  }
  await reseau.fermer();

  await ouvrir(page);
  const panneau = page.locator('app-group-panel').filter({ has: page.getByRole('heading', { name: groupe, exact: true }) });
  const jauge = (nom: string) => panneau.locator('app-gauge').filter({ hasText: nom });

  // Première grandeur par ordre alphabétique : l'humidité.
  await expect(jauge(interieur.nom).locator('.gauge-value-overlay')).toHaveText('48.0');
  await expect(jauge(interieur.nom).locator('.gauge-delta')).toHaveText('−34.0');

  await panneau.locator('.form-group').filter({ hasText: 'Grandeur' }).locator('select').selectOption('temperature');
  await expect(jauge(interieur.nom).locator('.gauge-value-overlay')).toHaveText('21.4°C');
  await expect(jauge(interieur.nom).locator('.gauge-delta')).toHaveText('+12.5°C');
  await expect(jauge(exterieur.nom).locator('.gauge-value-overlay')).toHaveText('8.9°C');
  veille.verifier();
});

test('une grandeur calculée donne la valeur de sa formule, et une formule fausse est refusée', async ({ page, browser }) => {
  const veille = surveiller(page);
  const creer = await preparation(page);
  const nom = unique('Atelier');
  const capteur = await creer('sensors/', {
    name: nom, slug: slug(nom), protocol: 'http_push', location: 'interior', is_active: true, connection_config: {},
  });
  const reseau = await reseauLora(browser);
  const r = await reseau.envoyer(`${API}api/sensors/${capteur.id}/data/`, { Authorization: `Bearer ${capteur.api_key}` },
    { timestamp: new Date(Date.now() - HEURE).toISOString(), data: { temperature: 21.5 } });
  expect(r.statut, JSON.stringify(r.corps)).toBe(201);
  await reseau.fermer();

  await ouvrir(page, `sensors/${capteur.id}/measures`);
  await page.getByRole('button', { name: '+ Nouvelle grandeur' }).click();
  const grandeur = unique('Fahrenheit');
  await page.getByLabel('Nom', { exact: true }).fill(grandeur);
  await page.getByLabel('Unité (optionnel)').fill('°F');
  await page.getByLabel('Formule Python').fill('temperature * 2');
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.getByText(/Nom inconnu : temperature/)).toBeVisible();
  await expect(page.locator('.chart-card')).toHaveCount(0);

  // La courbe est dessinée dans un canvas : sa valeur est lue dans la réponse que la page demande pour la tracer.
  const calcul = () => page.waitForResponse((x) => /\/api\/measures\/\d+\/compute\//.test(x.url()));
  await page.getByLabel('Formule Python').fill("row['temperature'] * 9/5 + 32");
  let tracee = calcul();
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.locator('.chart-card').filter({ hasText: grandeur })).toContainText("row['temperature'] * 9/5 + 32");
  let points = (await (await tracee).json()).points;
  expect(points).toHaveLength(1);
  expect(points[0].v).toBeCloseTo(70.7, 6);

  tracee = calcul();
  await page.reload();
  await expect(page.locator('.chart-card').filter({ hasText: grandeur })).toContainText('°F');
  points = (await (await tracee).json()).points;
  expect(points[0].v).toBeCloseTo(70.7, 6);

  // Corriger la formule recalcule la même grandeur, sans en créer une deuxième.
  await page.locator('.chart-card').filter({ hasText: grandeur }).getByRole('button', { name: 'Modifier', exact: true }).click();
  await page.getByLabel('Formule Python').fill("row['temperature'] * 2");
  tracee = calcul();
  await page.getByRole('button', { name: 'Enregistrer', exact: true }).click();
  await expect(page.locator('.chart-card').filter({ hasText: grandeur })).toContainText("row['temperature'] * 2");
  points = (await (await tracee).json()).points;
  expect(points[0].v).toBeCloseTo(43, 6);
  await expect(page.locator('.chart-card')).toHaveCount(1);
  veille.verifier();
});

test('le filtre par période ne garde que les mesures prises entre les deux dates', async ({ page, browser }) => {
  const veille = surveiller(page);
  const creer = await preparation(page);
  const nom = unique('Grenier');
  const capteur = await creer('sensors/', {
    name: nom, slug: slug(nom), protocol: 'http_push', location: 'interior', is_active: true, connection_config: {},
  });
  const ilYA = (jours: number) => new Date(Date.now() - jours * 24 * HEURE);
  const reseau = await reseauLora(browser);
  for (const [jours, temperature] of [[30, 11.1], [20, 22.2], [10, 33.3]]) {
    const r = await reseau.envoyer(`${API}api/sensors/${capteur.id}/data/`, { Authorization: `Bearer ${capteur.api_key}` },
      { timestamp: ilYA(jours).toISOString(), data: { temperature } });
    expect(r.statut, JSON.stringify(r.corps)).toBe(201);
  }
  await reseau.fermer();

  await ouvrir(page, `sensors/${capteur.id}/data`);
  const lignes = page.locator('tbody tr');
  await expect(lignes).toHaveCount(3);

  // Bornes à cinq jours de toute mesure : le fuseau du navigateur ne change rien.
  const saisie = (d: Date) => d.toISOString().slice(0, 16);
  await page.getByLabel('Début').fill(saisie(ilYA(25)));
  await page.getByLabel('Fin').fill(saisie(ilYA(15)));
  await page.getByRole('button', { name: 'Filtrer' }).click();
  await expect(lignes).toHaveCount(1);
  await expect(lignes.getByRole('cell', { name: '22.2', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Réinitialiser' }).click();
  await expect(lignes).toHaveCount(3);
  veille.verifier();
});

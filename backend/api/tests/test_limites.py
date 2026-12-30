"""Cas limites (relecture « metier-ux » du 2026-12-31) : taille de page hors
bornes, calcul d'une grandeur au-delà de 2000 lectures, booléens écartés du
cadrage des jauges."""
from datetime import timedelta

from django.utils import timezone

from api.models import ComputedMeasure, SensorReading
from .socle import SocleTestCase


class TailleDePageTests(SocleTestCase):
    """GET …/data/ : une taille de page nulle ou négative est ramenée à 1,
    au lieu d'une tranche négative refusée par l'ORM (erreur 500)."""

    def setUp(self):
        super().setUp()
        self.s = self.sensor('a')
        now = timezone.now()
        for i in range(3):
            SensorReading.objects.create(sensor=self.s, timestamp=now - timedelta(minutes=i), data={'t': i})

    def test_taille_de_page_nulle_ou_negative_sans_erreur(self):
        for taille in ('0', '-5'):
            with self.subTest(page_size=taille):
                resp = self.dev.get(f'/api/sensors/{self.s.id}/data/', {'page_size': taille})
                self.assertEqual(resp.status_code, 200)
                corps = resp.json()
                self.assertEqual(corps['page_size'], 1)
                self.assertEqual(corps['count'], 3)
                self.assertEqual(len(corps['results']), 1)


class CalculAuDelaDe2000Tests(SocleTestCase):
    """GET /api/measures/:id/compute/ borne le calcul à 2000 lectures : ce sont
    les plus récentes de la plage qui sont gardées, dans l'ordre chronologique."""

    def test_garde_les_2000_lectures_les_plus_recentes(self):
        s = self.sensor('dense')
        debut = timezone.now() - timedelta(days=1)
        SensorReading.objects.bulk_create([
            SensorReading(sensor=s, timestamp=debut + timedelta(seconds=10 * i), data={'t': i})
            for i in range(2005)
        ])
        m = ComputedMeasure.objects.create(sensor=s, name='T', formula="row['t']")
        resp = self.dev.get(f'/api/measures/{m.id}/compute/')
        self.assertEqual(resp.status_code, 200)
        valeurs = [p['v'] for p in resp.json()['points']]
        self.assertEqual(len(valeurs), 2000)
        self.assertEqual(valeurs[0], 5)
        self.assertEqual(valeurs[-1], 2004)
        self.assertEqual(valeurs, sorted(valeurs))


class CadrageDesJaugesTests(SocleTestCase):
    """Grandeur non thermique : la jauge se cadre sur les seules valeurs
    numériques de la période (un booléen n'est pas une mesure)."""

    def test_un_booleen_ne_compte_pas_dans_les_bornes(self):
        s = self.sensor('cuve', location='interior')
        now = timezone.now()
        SensorReading.objects.create(sensor=s, timestamp=now - timedelta(seconds=1), data={'niveau': True})
        SensorReading.objects.create(sensor=s, timestamp=now, data={'niveau': 5})
        resp = self.dev.get(f'/api/dashboard/groups/sensor/{s.id}/gauges/', {'field': 'niveau', 'period': 'day'})
        self.assertEqual(resp.status_code, 200)
        jauge = resp.json()['gauges'][0]
        self.assertEqual(jauge['value'], 5)
        # Seule la valeur 5 compte : marge de 1 de part et d'autre (écart nul).
        self.assertEqual((jauge['min'], jauge['max']), (4.0, 6.0))


class CouleurDeGrandeurTests(SocleTestCase):
    """La couleur d'une grandeur est un code #rrggbb : le graphique y ajoute
    un canal alpha, toute autre valeur donnait une courbe sans couleur."""

    def setUp(self):
        super().setUp()
        self.s = self.sensor('c')

    def creer(self, couleur):
        return self.dev.post(f'/api/sensors/{self.s.id}/measures/', {
            'sensor': self.s.id, 'name': f'G {couleur}', 'formula': "row['t']", 'color': couleur,
        }, format='json')

    def test_couleur_hors_format_refusee(self):
        for couleur in ('bleu', '#fff', 'red;x', '#12345g'):
            with self.subTest(color=couleur):
                resp = self.creer(couleur)
                self.assertEqual(resp.status_code, 400)
                self.assertIn('color', resp.json())
        self.assertEqual(ComputedMeasure.objects.count(), 0)

    def test_couleur_au_format_acceptee(self):
        self.assertEqual(self.creer('#2A78d6').status_code, 201)

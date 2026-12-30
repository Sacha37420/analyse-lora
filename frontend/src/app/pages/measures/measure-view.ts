import {
  Component, inject, OnInit, signal,
  ElementRef, ViewChild, AfterViewInit, OnDestroy,
} from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { FormsModule } from '@angular/forms';
import { LoraService, ComputedMeasure, MeasurePoint, Sensor } from '../../core/lora.service';
import { Chart, ChartData, ChartOptions, registerables } from 'chart.js';
import { messageErreur } from '../../core/http-error';
import { localInputToIso, toLocalInput } from '../../core/local-datetime';

Chart.register(...registerables);

@Component({
  selector: 'app-measure-view',
  standalone: true,
  imports: [RouterLink, FormsModule],
  templateUrl: './measure-view.html',
  styleUrl: './measure-view.scss',
})
export class MeasureViewComponent implements OnInit, OnDestroy {
  private lora  = inject(LoraService);
  private route = inject(ActivatedRoute);

  sensor   = signal<Sensor | null>(null);
  measures = signal<ComputedMeasure[]>([]);
  loading  = signal(true);
  error    = signal<string | null>(null);
  /** Échec d'un calcul ou d'une suppression : affiché sans masquer les graphiques. */
  actionError = signal<string | null>(null);

  // Formulaire nouvelle grandeur
  showForm    = signal(false);
  editingId   = signal<number | null>(null);
  formName    = '';
  formFormula = '';
  formUnit    = '';
  formColor   = this._defaultColor();
  formDesc    = '';
  formError   = signal<string | null>(null);
  saving      = signal(false);

  // Plage temporelle
  startDate = this._defaultStart();
  endDate   = '';

  // Graphiques (Chart.js instances)
  private charts = new Map<number, Chart>();

  get sensorId(): number {
    return Number(this.route.snapshot.paramMap.get('id'));
  }

  ngOnInit(): void {
    this.lora.getSensor(this.sensorId).subscribe({ next: s => this.sensor.set(s) });
    this.loadMeasures();
  }

  ngOnDestroy(): void {
    this.charts.forEach(c => c.destroy());
  }

  loadMeasures(): void {
    this.loading.set(true);
    this.error.set(null);
    this.actionError.set(null);
    this.lora.getMeasures(this.sensorId).subscribe({
      next: m => {
        this.measures.set(m);
        this.loading.set(false);
        setTimeout(() => m.forEach(measure => this.computeAndDraw(measure)), 100);
      },
      error: e => { this.error.set(messageErreur(e, 'Chargement des grandeurs impossible')); this.loading.set(false); },
    });
  }

  computeAndDraw(measure: ComputedMeasure): void {
    this.lora.computeMeasure(measure.id, {
      start: localInputToIso(this.startDate),
      end:   localInputToIso(this.endDate),
    }).subscribe({
      next: result => this.drawChart(measure, result.points),
      error: e => this.actionError.set(messageErreur(e, `Calcul de « ${measure.name} » impossible`)),
    });
  }

  private drawChart(measure: ComputedMeasure, points: MeasurePoint[]): void {
    const canvas = document.getElementById(`chart-${measure.id}`) as HTMLCanvasElement | null;
    if (!canvas) return;

    const existing = this.charts.get(measure.id);
    if (existing) existing.destroy();

    // Couleurs d'axe lues sur les tokens Foyer courants (thème actif au moment du tracé).
    const rootStyle = getComputedStyle(document.documentElement);
    const gridColor = rootStyle.getPropertyValue('--border').trim();
    const axisTextColor = rootStyle.getPropertyValue('--text-muted').trim();

    const labels = points.map(p => new Date(p.t).toLocaleString('fr-FR', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }));
    const values = points.map(p => p.v);

    const chart = new Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [{
          label: `${measure.name}${measure.unit ? ' (' + measure.unit + ')' : ''}`,
          data: values,
          borderColor:     measure.color,
          backgroundColor: measure.color + '22',
          borderWidth: 2,
          pointRadius: points.length > 200 ? 0 : 3,
          fill: true,
          tension: 0.3,
        }],
      },
      options: {
        responsive: true,
        animation: false,
        scales: {
          x: {
            ticks: { maxTicksLimit: 10, maxRotation: 0 },
            grid: { color: gridColor },
          },
          y: {
            title: { display: !!measure.unit, text: measure.unit, color: axisTextColor, font: { size: 12 } },
            grid: { color: gridColor },
          },
        },
        plugins: {
          legend: { display: true, position: 'top' },
          tooltip: { mode: 'index', intersect: false },
        },
      },
    });

    this.charts.set(measure.id, chart);
  }

  refreshAll(): void {
    this.actionError.set(null);
    this.measures().forEach(m => this.computeAndDraw(m));
  }

  // Formulaire
  openCreate(): void {
    this.editingId.set(null);
    this.formName = ''; this.formFormula = ''; this.formUnit = '';
    this.formColor = this._defaultColor(); this.formDesc = '';
    this.formError.set(null);
    this.showForm.set(true);
  }

  openEdit(m: ComputedMeasure): void {
    this.editingId.set(m.id);
    this.formName = m.name; this.formFormula = m.formula;
    this.formUnit = m.unit; this.formColor = m.color; this.formDesc = m.description;
    this.formError.set(null);
    this.showForm.set(true);
  }

  saveForm(): void {
    this.saving.set(true);
    this.formError.set(null);
    const data = {
      sensor: this.sensorId, // exigé par l'API, à la création comme à la modification
      name: this.formName, formula: this.formFormula,
      unit: this.formUnit, color: this.formColor, description: this.formDesc,
    };
    const id = this.editingId();
    const obs = id
      ? this.lora.updateMeasure(id, data)
      : this.lora.createMeasure(this.sensorId, data);

    obs.subscribe({
      next: () => { this.saving.set(false); this.showForm.set(false); this.loadMeasures(); },
      error: e => {
        this.saving.set(false);
        this.formError.set(e.error?.formula?.[0] ?? e.error?.name?.[0] ?? e.error?.color?.[0]
          ?? messageErreur(e, 'Enregistrement impossible'));
      },
    });
  }

  deleteMeasure(m: ComputedMeasure): void {
    if (!confirm(`Supprimer "${m.name}" ?`)) return;
    this.lora.deleteMeasure(m.id).subscribe({
      next: () => this.loadMeasures(),
      error: e => this.actionError.set(messageErreur(e, `Suppression de « ${m.name} » impossible`)),
    });
  }

  private _defaultStart(): string {
    // Heure locale : `toISOString()` donnait l'heure UTC, affichée comme locale.
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return toLocalInput(d);
  }

  /** Couleur proposée pour une nouvelle grandeur : premier token de série Foyer. */
  private _defaultColor(): string {
    return getComputedStyle(document.documentElement).getPropertyValue('--series-1').trim();
  }

  formulaHint(): string {
    return `Exemples : row['temperature']   |   row['humidity'] / 100   |   row['voltage'] * 3.3`;
  }
}

import re

from rest_framework import serializers
from .formula import FormulaError, compile_formula
from .models import Sensor, SensorUserAccess, SensorReading, ComputedMeasure, Webhook, WebhookUserAccess


class SensorUserAccessSerializer(serializers.ModelSerializer):
    class Meta:
        model  = SensorUserAccess
        fields = ['id', 'user_email', 'granted_at']
        read_only_fields = ['granted_at']


class WebhookUserAccessSerializer(serializers.ModelSerializer):
    class Meta:
        model  = WebhookUserAccess
        fields = ['id', 'user_email', 'granted_at']
        read_only_fields = ['granted_at']


class WebhookSensorSerializer(serializers.ModelSerializer):
    """Vue allégée d'un capteur, imbriquée dans le détail d'un Webhook."""

    device_id = serializers.SerializerMethodField()

    class Meta:
        model  = Sensor
        fields = ['id', 'name', 'slug', 'device_id']

    def get_device_id(self, obj) -> str:
        return (obj.connection_config or {}).get('device_id', '')


class WebhookSerializer(serializers.ModelSerializer):
    protocol_display = serializers.CharField(source='get_protocol_display', read_only=True)
    sensor_count      = serializers.SerializerMethodField()
    sensors           = WebhookSensorSerializer(many=True, read_only=True)
    user_accesses     = WebhookUserAccessSerializer(many=True, read_only=True)

    class Meta:
        model  = Webhook
        fields = [
            'id', 'name', 'protocol', 'protocol_display', 'connection_config',
            'api_key', 'weather_location', 'is_active',
            'created_at', 'updated_at', 'sensor_count', 'sensors', 'user_accesses',
        ]
        read_only_fields = ['api_key', 'created_at', 'updated_at']

    def get_sensor_count(self, obj) -> int:
        return obj.sensors.count()


class SensorSerializer(serializers.ModelSerializer):
    """Serializer complet — utilisé pour le détail et la gestion admin."""

    protocol_display = serializers.CharField(source='get_protocol_display', read_only=True)
    user_accesses    = SensorUserAccessSerializer(many=True, read_only=True)
    reading_count    = serializers.SerializerMethodField()
    webhook_name     = serializers.CharField(source='webhook.name', read_only=True, default=None)

    class Meta:
        model  = Sensor
        fields = [
            'id', 'name', 'slug', 'description', 'protocol', 'protocol_display',
            'connection_config', 'api_key', 'webhook', 'webhook_name', 'location',
            'weather_location', 'is_active',
            'created_at', 'updated_at', 'user_accesses', 'reading_count',
        ]
        read_only_fields = ['api_key', 'created_at', 'updated_at']

    def get_reading_count(self, obj) -> int:
        return obj.readings.count()

    def validate(self, attrs):
        # Un webhook ne route que les uplinks de son protocole : un capteur qui
        # y est rattaché garde le même (règle déjà tenue par PUT …/connection/).
        # Vérifié seulement quand l'un des deux change : un PATCH de la seule
        # localisation météo ne bute pas sur un état antérieur.
        if 'protocol' not in attrs and 'webhook' not in attrs:
            return attrs
        protocol = attrs.get('protocol', getattr(self.instance, 'protocol', None))
        webhook  = attrs['webhook'] if 'webhook' in attrs else getattr(self.instance, 'webhook', None)
        if webhook is not None and protocol != webhook.protocol:
            raise serializers.ValidationError({'protocol': (
                f"Ce capteur est rattaché au webhook « {webhook.name} » en protocole {webhook.protocol} : "
                "détachez-le (page Connexion) avant de changer de protocole."
            )})
        return attrs


class SensorReadSerializer(SensorSerializer):
    """Fiche capteur pour qui n'est pas dans `developers` (accès direct ou par
    webhook) : sans `api_key` (elle permet d'injecter des mesures), sans
    `connection_config` ni `user_accesses` (les autres titulaires)."""

    class Meta(SensorSerializer.Meta):
        fields = [f for f in SensorSerializer.Meta.fields
                  if f not in ('api_key', 'connection_config', 'user_accesses')]


class SensorListSerializer(serializers.ModelSerializer):
    """Serializer allégé pour la liste des capteurs."""

    protocol_display = serializers.CharField(source='get_protocol_display', read_only=True)
    reading_count    = serializers.SerializerMethodField()
    last_reading     = serializers.SerializerMethodField()
    webhook_name     = serializers.CharField(source='webhook.name', read_only=True, default=None)

    class Meta:
        model  = Sensor
        fields = [
            'id', 'name', 'slug', 'description', 'protocol', 'protocol_display',
            'webhook', 'webhook_name', 'location', 'weather_location',
            'is_active', 'created_at', 'reading_count', 'last_reading',
        ]

    def get_reading_count(self, obj) -> int:
        return obj.readings.count()

    def get_last_reading(self, obj):
        reading = obj.readings.first()
        if reading:
            return {'timestamp': reading.timestamp, 'data': reading.data}
        return None


class SensorReadingSerializer(serializers.ModelSerializer):
    class Meta:
        model  = SensorReading
        fields = ['id', 'timestamp', 'data', 'received_at']
        read_only_fields = ['received_at']


class ComputedMeasureSerializer(serializers.ModelSerializer):
    class Meta:
        model  = ComputedMeasure
        fields = ['id', 'sensor', 'name', 'description', 'formula', 'unit', 'color', 'created_at']
        read_only_fields = ['created_at']

    def validate_color(self, value):
        # Le graphique ajoute un canal alpha au code (`color + '22'`) : seul un
        # « #rrggbb » donne une couleur valide, le reste une courbe invisible.
        if not re.fullmatch(r'#[0-9a-fA-F]{6}', value):
            raise serializers.ValidationError("Couleur attendue au format #rrggbb (ex. #2a78d6).")
        return value

    def validate_formula(self, value):
        # Refusée ici (400) plutôt qu'à chaque calcul : voir api/formula.py.
        try:
            compile_formula(value)
        except FormulaError as exc:
            raise serializers.ValidationError(str(exc))
        return value

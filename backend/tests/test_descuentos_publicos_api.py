from decimal import Decimal

from fastapi.testclient import TestClient

from main import app
from models.descuento import AplicaDescuentoEnum, Descuento
from services.pricing_service import PricingService

client = TestClient(app)

URL = "/api/v1/descuentos"


def _descuento(codigo, aplica_a, porcentaje, edad_min=None, edad_max=None):
    return Descuento(
        codigo=codigo,
        nombre=f"Descuento {codigo}",
        aplica_a=aplica_a,
        porcentaje=Decimal(porcentaje),
        edad_min=edad_min,
        edad_max=edad_max,
        activo=True,
    )


def test_publica_los_descuentos_activos_con_lo_necesario_para_calcular(monkeypatch):
    descuentos = [
        _descuento("menores", AplicaDescuentoEnum.edad, "50", 0, 11),
        _descuento("socio", AplicaDescuentoEnum.socio, "20.5"),
    ]
    monkeypatch.setattr(PricingService, "_descuentos_activos", staticmethod(lambda db: descuentos))

    response = client.get(URL)

    assert response.status_code == 200
    assert response.json() == [
        {
            "codigo": "menores",
            "nombre": "Descuento menores",
            "aplica_a": "edad",
            "porcentaje": 50.0,
            "edad_min": 0,
            "edad_max": 11,
        },
        {
            "codigo": "socio",
            "nombre": "Descuento socio",
            "aplica_a": "socio",
            "porcentaje": 20.5,
            "edad_min": None,
            "edad_max": None,
        },
    ]


def test_sin_descuentos_activos_devuelve_una_lista_vacia(monkeypatch):
    monkeypatch.setattr(PricingService, "_descuentos_activos", staticmethod(lambda db: []))

    response = client.get(URL)

    assert response.status_code == 200
    assert response.json() == []


def test_no_pide_autenticacion_ni_expone_ids(monkeypatch):
    descuentos = [_descuento("jubilados", AplicaDescuentoEnum.edad, "30", 65, 120)]
    monkeypatch.setattr(PricingService, "_descuentos_activos", staticmethod(lambda db: descuentos))

    response = client.get(URL)  # sin token

    assert response.status_code == 200
    assert "id" not in response.json()[0]
    assert "activo" not in response.json()[0]

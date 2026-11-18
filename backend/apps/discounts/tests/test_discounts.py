"""Admin discounts — who can manage them, validation, and the single effective price everywhere."""

from datetime import timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.catalog.filters_product import annotate_effective_price
from apps.catalog.models import Category, Product, ProductCategory, ProductVariant
from apps.catalog.tests.factories import ProductFactory
from apps.discounts import services
from apps.discounts.models import Discount

pytestmark = pytest.mark.django_db

A = "/api/v1/admin/discounts/"


@pytest.fixture(autouse=True)
def _fresh_index():
    services.invalidate()
    yield
    services.invalidate()


def window(start_hours=-1, end_hours=48):
    now = timezone.now()
    return {"starts_at": (now + timedelta(hours=start_hours)).isoformat(), "ends_at": (now + timedelta(hours=end_hours)).isoformat()}


def make(kind="percentage", value="20", target="products", products=(), categories=(), start_hours=-1, end_hours=48, active=True):
    now = timezone.now()
    d = Discount.objects.create(
        name=f"{kind} {value}", kind=kind, value=Decimal(value), target_type=target, is_active=active,
        starts_at=now + timedelta(hours=start_hours), ends_at=now + timedelta(hours=end_hours),
    )
    if products:
        d.products.set(products)
    if categories:
        d.categories.set(categories)
    services.invalidate()
    return d


def product(price="1000.00", **kw):
    return ProductFactory(status="published", regular_price=Decimal(price), discount_price=None, **kw)


def fresh(p):
    return Product.objects.get(pk=p.pk)


# --- access ---------------------------------------------------------------------------------------------------------------


def test_only_admin_manages_discounts(api_client, auth_client, cce_user, customer, admin_user):
    p = product()
    body = {"name": "Sale", "kind": "percentage", "value": "10", "target_type": "products", "product_ids": [p.pk], **window()}
    assert api_client.post(A, body, format="json").status_code == 401
    for user in (cce_user, customer):
        assert auth_client(user).post(A, body, format="json").status_code == 403
        assert auth_client(user).get(A).status_code == 403
    assert auth_client(admin_user).post(A, body, format="json").status_code == 201


# --- validation -----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("override", [
    {"value": "0"}, {"value": "101"}, {"product_ids": []},
    {"kind": "fixed", "value": "5000"},  # more than the product's price
])
def test_invalid_discounts_are_rejected(auth_client, admin_user, override):
    p = product("1000.00")
    body = {"name": "Sale", "kind": "percentage", "value": "10", "target_type": "products", "product_ids": [p.pk], **window(), **override}
    assert auth_client(admin_user).post(A, body, format="json").status_code == 400


def test_end_must_be_after_start_and_category_must_be_given(auth_client, admin_user):
    w = window()
    client = auth_client(admin_user)
    assert client.post(A, {"name": "x", "kind": "percentage", "value": "10", "target_type": "category",
                           "starts_at": w["ends_at"], "ends_at": w["starts_at"], "category_ids": [Category.objects.create(name="C", slug="c").pk]},
                       format="json").status_code == 400
    assert client.post(A, {"name": "x", "kind": "percentage", "value": "10", "target_type": "category", **w}, format="json").status_code == 400


# --- pricing ---------------------------------------------------------------------------------------------------------------


def test_percentage_and_fixed_prices():
    p = product("2000.00")
    make(products=[p], value="20")
    assert fresh(p).effective_price == Decimal("1600.00") and fresh(p).discount_percentage == 20
    Discount.objects.all().delete()
    make(kind="fixed", value="300", products=[p])
    assert fresh(p).effective_price == Decimal("1700.00") and fresh(p).applied_discount["type"] == "fixed"


def test_regular_price_is_never_changed_and_returns_after_expiry():
    p = product("2000.00")
    d = make(products=[p], value="20")
    assert fresh(p).regular_price == Decimal("2000.00")
    Discount.objects.filter(pk=d.pk).update(ends_at=timezone.now() - timedelta(minutes=1))
    services.invalidate()
    assert fresh(p).effective_price == Decimal("2000.00") and not fresh(p).on_sale


def test_scheduled_and_inactive_discounts_do_not_apply():
    p = product("1000.00")
    make(products=[p], value="50", start_hours=2)
    make(products=[p], value="40", active=False)
    assert fresh(p).effective_price == Decimal("1000.00")


def test_category_discount_includes_sub_categories_only():
    parent = Category.objects.create(name="Skincare", slug="skincare")
    child = Category.objects.create(name="Serums", slug="serums", parent=parent)
    inside, outside = product("1000.00"), product("1000.00")
    ProductCategory.objects.create(product=inside, category=child, is_primary=True)
    make(target="category", categories=[parent], value="10")
    assert fresh(inside).effective_price == Decimal("900.00")
    assert fresh(outside).effective_price == Decimal("1000.00")


def test_product_discount_beats_category_and_own_sale_competes_without_stacking():
    cat = Category.objects.create(name="Lips", slug="lips")
    p = product("1000.00")
    ProductCategory.objects.create(product=p, category=cat, is_primary=True)
    make(target="category", categories=[cat], value="50")  # 500
    make(products=[p], value="10")  # 900 — product-specific wins even though the category one is cheaper
    assert fresh(p).effective_price == Decimal("900.00") and fresh(p).applied_discount["value"] == Decimal("10.00")
    Product.objects.filter(pk=p.pk).update(discount_price=Decimal("850.00"))
    assert fresh(p).effective_price == Decimal("850.00") and fresh(p).applied_discount is None  # the lower one, not both


def test_variants_are_discounted_on_their_own_price():
    p = product("1000.00", has_variants=True)
    v = ProductVariant.objects.create(product=p, sku="V-1", regular_price=Decimal("1200.00"), stock_quantity=5)
    make(products=[p], value="25")
    assert ProductVariant.objects.get(pk=v.pk).effective_price == Decimal("900.00")


def test_sql_price_matches_python_price():
    p = product("1000.00")
    make(products=[p], kind="fixed", value="150")
    row = annotate_effective_price(Product.objects.filter(pk=p.pk)).values("effective_price_db", "on_sale_db").get()
    assert row["effective_price_db"] == fresh(p).effective_price == Decimal("850.00") and row["on_sale_db"] is True


def test_status_filters(auth_client, admin_user):
    p = product()
    make(products=[p])
    make(products=[p], start_hours=5)
    make(products=[p], start_hours=-48, end_hours=-1)
    make(products=[p], active=False)
    client = auth_client(admin_user)
    for status in ("active", "scheduled", "expired", "inactive"):
        body = client.get(f"{A}?status={status}").json()
        assert body["count"] == 1 and body["results"][0]["status"] == status


def test_a_discount_can_cover_several_categories():
    face, lips, other = (Category.objects.create(name=n, slug=n.lower()) for n in ("Face", "Lips", "Hair"))
    a, b, c = product("1000.00"), product("1000.00"), product("1000.00")
    for prod, cat in ((a, face), (b, lips), (c, other)):
        ProductCategory.objects.create(product=prod, category=cat, is_primary=True)
    make(target="category", categories=[face, lips], value="10")
    assert fresh(a).effective_price == fresh(b).effective_price == Decimal("900.00")
    assert fresh(c).effective_price == Decimal("1000.00")


def test_category_discount_needs_at_least_one_category(auth_client, admin_user):
    body = {"name": "x", "kind": "percentage", "value": "10", "target_type": "category", "category_ids": [], **window()}
    assert auth_client(admin_user).post(A, body, format="json").status_code == 400


# --- categories + specific products (OR semantics) -------------------------------------------------------------------


def test_mixed_target_covers_categories_and_products_without_double_discounting():
    women = Category.objects.create(name="Women", slug="women")
    saree = Category.objects.create(name="Saree", slug="saree")
    in_women, in_saree, explicit, overlap, outside = (product("1000.00") for _ in range(5))
    ProductCategory.objects.create(product=in_women, category=women, is_primary=True)
    ProductCategory.objects.create(product=in_saree, category=saree, is_primary=True)
    ProductCategory.objects.create(product=overlap, category=women, is_primary=True)

    make(target="mixed", categories=[women, saree], products=[explicit, overlap], value="10")

    for p in (in_women, in_saree, explicit, overlap):
        assert fresh(p).effective_price == Decimal("900.00"), p.pk
    # Selected explicitly AND inside a chosen category: still a single 10% reduction, not 19%.
    assert fresh(overlap).effective_price == Decimal("900.00") and fresh(overlap).discount_percentage == 10
    assert fresh(outside).effective_price == Decimal("1000.00")


def test_all_products_target_prices_every_published_product():
    published = product("1000.00")
    draft = ProductFactory(status="draft", regular_price=Decimal("1000.00"), discount_price=None)
    make(target="all", value="25")
    assert fresh(published).effective_price == Decimal("750.00")
    assert fresh(draft).effective_price == Decimal("1000.00")  # only published products are covered


def test_admin_saves_categories_and_products_together(auth_client, admin_user):
    women = Category.objects.create(name="Women", slug="women")
    in_women, explicit = product("1000.00"), product("1000.00")
    ProductCategory.objects.create(product=in_women, category=women, is_primary=True)
    body = {
        "name": "Mixed", "kind": "percentage", "value": "10", "target_type": "mixed",
        "category_ids": [women.pk], "product_ids": [explicit.pk, in_women.pk], **window(),
    }
    response = auth_client(admin_user).post(A, body, format="json")
    assert response.status_code == 201, response.json()
    discount = Discount.objects.get(pk=response.json()["id"])
    assert list(discount.categories.values_list("id", flat=True)) == [women.pk]
    assert set(discount.products.values_list("id", flat=True)) == {explicit.pk, in_women.pk}
    assert response.json()["product_count"] == 2  # in_women (category) + explicit, de-duplicated


def test_editing_a_mixed_discount_keeps_both_selections(auth_client, admin_user):
    women = Category.objects.create(name="Women", slug="women")
    in_women, explicit = product("1000.00"), product("1000.00")
    ProductCategory.objects.create(product=in_women, category=women, is_primary=True)
    discount = make(target="mixed", categories=[women], products=[explicit, in_women], value="10")
    response = auth_client(admin_user).patch(f"{A}{discount.pk}/", {"name": "Renamed"}, format="json")
    assert response.status_code == 200, response.json()
    discount.refresh_from_db()
    assert list(discount.categories.values_list("id", flat=True)) == [women.pk]
    assert set(discount.products.values_list("id", flat=True)) == {explicit.pk, in_women.pk}


@pytest.mark.parametrize("override", [{"category_ids": []}, {"product_ids": []}])
def test_mixed_target_needs_categories_and_products(auth_client, admin_user, override):
    category = Category.objects.create(name="Women", slug="women")
    p = product("1000.00")
    body = {"name": "Mixed", "kind": "percentage", "value": "10", "target_type": "mixed",
            "category_ids": [category.pk], "product_ids": [p.pk], **window(), **override}
    assert auth_client(admin_user).post(A, body, format="json").status_code == 400


# --- storefront: homepage sections ---------------------------------------------------------------------------------------


def test_active_discounts_endpoint_lists_only_live_discounts_that_price_something(api_client):
    priced = product("1000.00")
    live = make(products=[priced], value="20")
    make(products=[priced], value="30", start_hours=3)  # scheduled
    make(products=[priced], value="30", active=False)  # switched off
    make(products=[priced], value="30", start_hours=-48, end_hours=-1)  # expired
    body = api_client.get("/api/v1/discounts/active/").json()
    assert [d["id"] for d in body] == [live.id] and body[0]["name"] == live.name and body[0]["product_count"] == 1


def test_products_filter_by_discount_shows_only_the_products_it_prices(api_client):
    cat = Category.objects.create(name="Glow", slug="glow")
    a, b, outside = product("1000.00"), product("1000.00"), product("1000.00")
    for p in (a, b):
        ProductCategory.objects.create(product=p, category=cat, is_primary=True)
    category_discount = make(target="category", categories=[cat], value="10")
    make(products=[b], value="5")  # b is priced by its own product discount instead
    names = [p["name"] for p in api_client.get(f"/api/v1/products/?discount={category_discount.id}").json()["results"]]
    assert names == [a.name] and outside.name not in names
    Discount.objects.filter(pk=category_discount.pk).update(is_active=False)
    services.invalidate()
    assert api_client.get(f"/api/v1/products/?discount={category_discount.id}").json()["count"] == 0

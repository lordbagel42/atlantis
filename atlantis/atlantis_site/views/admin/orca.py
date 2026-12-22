"""The slicer on the T1 review page talks to Orca Cloud through here.

The browser calls root/orca/<path>, and this forwards the call to the Orca
API with Atlantis's key, so the key never leaves the server. It forwards only
the slicer's own API (the same rules as createOrcaForwarder in orca-react's
forward.ts): /healthz, /v1/jobs and below, and /v2/..., by GET, POST or
DELETE, with a short list of headers each way and never the reviewer's
cookies. Bodies stream both ways, since G-code and sliced 3MF files run to
several MB.
"""

import io
import re
import zipfile
from pathlib import Path

import requests
from django.conf import settings
from django.http import Http404, HttpResponse, HttpResponseNotAllowed, JsonResponse, StreamingHttpResponse
from django.shortcuts import redirect, render

from ...models import Ship
from ..helpers import check_perms, staff_member_required
from .queue import is_own_item
from .review import T1_VIEW_PERMS

EXTENSION_DIR = Path(__file__).resolve().parents[2] / "extension"
EXTENSION_HOME = "https://atlantis.hackclub.com"

ALLOWED_PATH = re.compile(r"^(?:healthz|v1/jobs(?:/[A-Za-z0-9._-]+)*|v2(?:/[A-Za-z0-9._-]+)+)$")
ALLOWED_METHODS = ("GET", "POST", "DELETE")
REQUEST_HEADERS = ("Accept", "Content-Type", "Content-Length")
RESPONSE_HEADERS = ("Content-Type", "Content-Disposition", "Cache-Control", "ETag", "Retry-After")
TIMEOUT_SECONDS = 300
CHUNK = 64 * 1024


class _Body:
    """The request body as a stream of known length, so requests sends it
    with Content-Length rather than chunked, and without reading it whole."""

    def __init__(self, request, length):
        self.request = request
        self.length = length

    def __len__(self):
        return self.length

    def read(self, size=-1):
        return self.request.read(size)

    def __iter__(self):
        return iter(lambda: self.request.read(CHUNK), b"")


@staff_member_required
@check_perms(T1_VIEW_PERMS)
def orca_forward(request, path):
    if not settings.SLICER_PROTOTYPE:
        raise Http404
    if not ALLOWED_PATH.match(path) or any(part in (".", "..") for part in path.split("/")):
        raise Http404
    if request.method not in ALLOWED_METHODS:
        return HttpResponseNotAllowed(ALLOWED_METHODS)
    if not settings.ORCA_API_KEY:
        return JsonResponse({"error": "The slicer isn't configured on this server."}, status=503)

    # Skipping empty ones: the WSGI server gives a bodiless GET an empty
    # Content-Length, which the API answers with 400.
    headers = {name: request.headers[name] for name in REQUEST_HEADERS if request.headers.get(name)}
    headers["Authorization"] = f"Bearer {settings.ORCA_API_KEY}"
    # Uncompressed, so the Content-Length passed back matches the body.
    headers["Accept-Encoding"] = "identity"

    body = None
    if request.method == "POST":
        length = int(request.headers.get("Content-Length") or 0)
        body = _Body(request, length) if length else None

    try:
        upstream = requests.request(
            request.method,
            f"{settings.ORCA_API_URL.rstrip('/')}/{path}",
            params=[(key, value) for key, values in request.GET.lists() for value in values],
            headers=headers,
            data=body,
            stream=True,
            allow_redirects=False,
            timeout=TIMEOUT_SECONDS,
        )
    except requests.RequestException:
        return JsonResponse({"error": "Orca API is unreachable"}, status=502)

    response = StreamingHttpResponse(
        upstream.raw.stream(CHUNK, decode_content=False),
        status=upstream.status_code,
    )
    for name in RESPONSE_HEADERS:
        if name in upstream.headers:
            response[name] = upstream.headers[name]
    if "Content-Length" in upstream.headers and "Content-Encoding" not in upstream.headers:
        response["Content-Length"] = upstream.headers["Content-Length"]
    response._resource_closers.append(upstream.close)
    return response


@staff_member_required
@check_perms(T1_VIEW_PERMS)
def slicer(request):
    """The slicer on a page of its own, for files that aren't part of a review.

    The Atlantislice extension opens this for a Printables model with
    ?printables=<id>, which goes to that model's T1 review when it has one.
    """
    if not settings.SLICER_PROTOTYPE:
        raise Http404
    model_id = request.GET.get("printables", "")
    if not re.fullmatch(r"[0-9]{1,12}", model_id):
        model_id = ""
    if model_id:
        ships = Ship.objects.filter(
            status=Ship.ShipStatus.T1_QUEUE,
            project__deleted=False,
            project__printablesUrl__regex=rf"/model/{model_id}([^0-9]|$)",
        ).select_related("project").order_by("created_at")
        for ship in ships:
            if ship.timelapse_cleared and not is_own_item("t1", ship, request.user):
                return redirect("review_project", ship_id=ship.id)
    return render(request, "root/slicer.html", {"slicer_model": None, "slicer_printables": model_id})


@staff_member_required
@check_perms(T1_VIEW_PERMS)
def slicer_extension(request):
    """The Atlantislice extension as a .zip, set to send to this Atlantis."""
    if not settings.SLICER_PROTOTYPE:
        raise Http404
    home = request.build_absolute_uri("/").rstrip("/")
    packed = io.BytesIO()
    with zipfile.ZipFile(packed, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(EXTENSION_DIR.iterdir()):
            content = path.read_bytes()
            if path.name == "manifest.json":
                content = content.replace(EXTENSION_HOME.encode(), home.encode())
            archive.writestr(f"atlantislice/{path.name}", content)
    return HttpResponse(packed.getvalue(), content_type="application/zip", headers={
        "Content-Disposition": 'attachment; filename="atlantislice.zip"',
    })

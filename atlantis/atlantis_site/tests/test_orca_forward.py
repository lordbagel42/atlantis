import io
import json
import zipfile
from unittest.mock import MagicMock, patch

from django.test import override_settings
from django.urls import reverse

from .base import BaseTestCase, grant_perms, make_project, make_ship, make_user

UPSTREAM = "atlantis_site.views.admin.orca.requests.request"


def upstream_response(body=b'{"jobs": []}', status=200, headers=None):
	response = MagicMock()
	response.status_code = status
	response.headers = {"Content-Type": "application/json", "Set-Cookie": "upstream=1", **(headers or {})}
	response.raw = MagicMock()
	response.raw.stream.return_value = iter([body])
	return response


@override_settings(SLICER_PROTOTYPE=True, ORCA_API_KEY="secret-key", ORCA_API_URL="https://orca.example")
class OrcaForwardTests(BaseTestCase):
	"""root/orca/ adds Atlantis's key to the slicer's calls, so it must reach
	only the slicer's API and never pass the reviewer's cookies on."""

	def setUp(self):
		super().setUp()
		self.client.force_login(grant_perms(make_user("t1rev"), "t1_review"))

	def test_forwards_with_the_key_and_without_the_reviewers_cookies(self):
		with patch(UPSTREAM, return_value=upstream_response()) as request:
			response = self.client.get("/root/orca/v1/jobs?limit=5", HTTP_ACCEPT="application/json")

		self.assertEqual(response.status_code, 200)
		self.assertEqual(b"".join(response.streaming_content), b'{"jobs": []}')
		self.assertNotIn("upstream", response.get("Set-Cookie", ""))
		method, url = request.call_args.args
		kwargs = request.call_args.kwargs
		self.assertEqual((method, url), ("GET", "https://orca.example/v1/jobs"))
		self.assertEqual(kwargs["params"], [("limit", "5")])
		self.assertEqual(kwargs["headers"]["Authorization"], "Bearer secret-key")
		self.assertEqual(kwargs["headers"]["Accept"], "application/json")
		self.assertNotIn("Cookie", kwargs["headers"])

	def test_streams_a_posted_body(self):
		with patch(UPSTREAM, return_value=upstream_response(status=201)) as request:
			response = self.client.post("/root/orca/v2/uploads", data=b'{"size": 3}', content_type="application/json")

		self.assertEqual(response.status_code, 201)
		body = request.call_args.kwargs["data"]
		self.assertEqual(len(body), 11)
		self.assertEqual(body.read(), b'{"size": 3}')

	def test_refuses_paths_outside_the_slicer_api(self):
		with patch(UPSTREAM) as request:
			for path in ("openapi.json", "v1/other", "v2", "v1/jobs/../../admin", "healthz/x"):
				with self.subTest(path=path):
					self.assertEqual(self.client.get(f"/root/orca/{path}").status_code, 404)
		request.assert_not_called()

	def test_refuses_other_methods(self):
		with patch(UPSTREAM) as request:
			self.assertEqual(self.client.put("/root/orca/v1/jobs").status_code, 405)
		request.assert_not_called()

	def test_off_unless_the_slicer_is_on(self):
		with override_settings(SLICER_PROTOTYPE=False), patch(UPSTREAM) as request:
			self.assertEqual(self.client.get("/root/orca/healthz").status_code, 404)
		request.assert_not_called()

	def test_not_for_someone_who_cannot_review(self):
		self.client.force_login(make_user("nobody", slack_id="U0NOBODY"))
		with patch(UPSTREAM) as request:
			self.assertNotEqual(self.client.get("/root/orca/healthz").status_code, 200)
		request.assert_not_called()


@override_settings(SLICER_PROTOTYPE=True)
class SlicerPageTests(BaseTestCase):
	"""root/slicer/ is where the Atlantislice extension sends a Printables
	model's files: to the model's review when it has one."""

	def setUp(self):
		super().setUp()
		self.reviewer = grant_perms(make_user("t1rev"), "t1_review")
		self.client.force_login(self.reviewer)

	def ship_listing(self, owner, model, **kwargs):
		url = f"https://www.printables.com/model/{model}-thing"
		return make_ship(make_project(owner, printablesUrl=url), **kwargs)

	def test_opens_the_review_of_that_model_only(self):
		owner = make_user("shipper")
		self.ship_listing(owner, 12345)
		ship = self.ship_listing(owner, 1234)
		self.assertRedirects(
			self.client.get("/root/slicer/?printables=1234"), f"/root/review/{ship.id}", fetch_redirect_response=False,
		)

	def test_opens_a_bare_slicer_when_the_reviewer_has_no_review_of_it(self):
		self.ship_listing(self.reviewer, 1)
		self.ship_listing(make_user("waiting"), 2, timelapse_approved=False)
		for query, model in (("?printables=1", "1"), ("?printables=2", "2"), ("?printables=3", "3"), ("?printables=(", ""), ("", "")):
			with self.subTest(query=query):
				self.assertContains(self.client.get(f"/root/slicer/{query}"), f'data-printables="{model}"')

	def test_the_extension_sends_to_the_atlantis_it_came_from(self):
		response = self.client.get("/root/slicer/extension.zip", HTTP_HOST="preview.example", secure=True)
		with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
			manifest = json.loads(archive.read("atlantislice/manifest.json"))
			self.assertIn("atlantislice/background.js", archive.namelist())
		self.assertEqual(manifest["host_permissions"], ["https://*.printables.com/*", "https://preview.example/*"])

	def test_the_rail_links_to_the_slicer_only_while_it_is_on(self):
		self.assertContains(self.client.get("/root/slicer/"), '<a href="/root/slicer/" aria-current="page">slicer</a>', html=True)
		with override_settings(SLICER_PROTOTYPE=False):
			self.assertNotContains(self.client.get(reverse("review_dash")), "/root/slicer/")

	def test_only_reviewers_get_them(self):
		self.client.force_login(make_user("nobody"))
		for path in ("/root/slicer/", "/root/slicer/extension.zip"):
			with self.subTest(path=path):
				self.assertNotEqual(self.client.get(path).status_code, 200)

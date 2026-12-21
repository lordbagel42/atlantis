from unittest.mock import MagicMock, patch

from django.test import override_settings

from .base import BaseTestCase, grant_perms, make_user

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

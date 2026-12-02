"""Camera access: the owner, the people it is shared with, and always the administrator."""
from datetime import datetime, timedelta
from unittest import mock
from urllib.parse import urlencode

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from . import device_services
from .models import BatchSensorLink, Device, DeviceMonitor, DeviceReading, DeviceScan, PairingCode
from .supabase_auth import SupabaseUser
from . import batch_creation, device_views
from .test_devices import BUYER, OPERATOR, as_user

ADMIN = SupabaseUser('99999999-9999-9999-9999-999999999999', 'agriresq@gmail.com', 'ADMIN')


class AdminMonitoringTests(TestCase):
    def setUp(self):
        self.app = APIClient()
        self.app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        self.mine = Device.objects.create(operator_id=OPERATOR.id, name='Stall 1 Cam', mac='AA:BB:CC:DD:EE:01', device_token='token-one')
        self.theirs = Device.objects.create(operator_id='33333333-3333-3333-3333-333333333333', name='Stall 2 Cam',
                                            mac='AA:BB:CC:DD:EE:02', device_token='token-two')

    def test_admin_sees_every_camera(self):
        with as_user(ADMIN):
            r = self.app.get('/api/devices/')
        self.assertEqual(r.status_code, 200)
        self.assertEqual({d['name'] for d in r.json()}, {'Stall 1 Cam', 'Stall 2 Cam'})
        self.assertIn('operator_id', r.json()[0])

    def test_operator_still_sees_only_their_own(self):
        with as_user(OPERATOR):
            names = [d['name'] for d in self.app.get('/api/devices/').json()]
        self.assertEqual(names, ['Stall 1 Cam'])

    def test_sensor_lists_all_active_stall_listings_without_a_manual_batch_link(self):
        sensor = Device.objects.create(
            operator_id=OPERATOR.id, kind='SENSOR', dht_pin=4,
            mac='AA:BB:CC:DD:EE:03', device_token='sensor-token',
        )
        expiry = (timezone.now() + timedelta(days=1)).isoformat()
        product = {'id': 20, 'crop_type': 'CARROT', 'freshness_status': 'GREEN',
                   'quantity_kg': 10, 'is_listed': True}
        candidates = [
            {'id': 31, 'expires_at': expiry, 'product': product},
            {'id': 32, 'expires_at': expiry, 'product': {**product, 'id': 21, 'crop_type': 'CUCUMBER'}},
            {'id': 33, 'expires_at': expiry, 'product': {**product, 'id': 22, 'freshness_status': 'RED'}},
            {'id': 34, 'expires_at': timezone.now().isoformat(), 'product': {**product, 'id': 23}},
        ]
        with as_user(OPERATOR), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', return_value=candidates) as select:
            response = self.app.get(f'/api/devices/{sensor.id}/')
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()['product_id'])
        self.assertEqual([item['listing_id'] for item in response.json()['sensor_listings']], [32, 31])
        self.assertEqual(select.call_args.args[1], {'operator_id': OPERATOR.id, 'listing_status': 'ACTIVE'})

    def test_rotten_batch_unlinks_every_device_and_rejects_relink(self):
        self.mine.product_id = 20
        self.mine.eta_start = 2
        self.mine.save()
        sensor = Device.objects.create(
            operator_id=OPERATOR.id, kind='SENSOR', product_id=20, life_lost=1,
            mac='AA:BB:CC:DD:EE:03', device_token='sensor-token',
        )
        product = {'id': 20, 'operator_id': OPERATOR.id, 'freshness_status': 'RED'}
        BatchSensorLink.objects.create(product_id=20, operator_id=OPERATOR.id, sensor=sensor)
        with as_user(OPERATOR), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', return_value=[product]):
            response = self.app.post('/api/batches/20/unlink-rotten/')
            relink = self.app.patch(f'/api/devices/{self.mine.id}/', {'product_id': 20}, format='json')
        self.assertEqual(response.status_code, 204)
        self.assertEqual(relink.status_code, 400)
        self.assertFalse(BatchSensorLink.objects.filter(product_id=20).exists())
        for device in (self.mine, sensor):
            device.refresh_from_db()
            self.assertIsNone(device.product_id)
            self.assertIsNone(device.eta_start)
            self.assertEqual(device.life_lost, 0)

    def test_gallery_marks_the_batch_photo_but_keeps_later_camera_frames_available(self):
        photo = DeviceScan.objects.create(device=self.mine, operator_id=OPERATOR.id, detected=True,
                                          image='scans/photo.jpg', source='MANUAL', ml_confidence=0.9)
        frame = DeviceScan.objects.create(device=self.mine, operator_id=OPERATOR.id, detected=True,
                                           image='scans/frame.jpg', source='AUTO', product_id=20, ml_confidence=0.9)

        def select(table, match, select):
            if table == 'batch_listing_history':
                return []
            if table == 'marketplace_listings':
                return [{'product_id': 30, 'listing_status': 'ACTIVE',
                         'expires_at': (timezone.now() + timedelta(days=1)).isoformat()}]
            if 'source_scan_id' in match:
                return [{'id': 30, 'source_scan_id': photo.pk}]
            return [{'id': 20, 'source_scan_id': None, 'created_at': (frame.created_at - timedelta(hours=1)).isoformat()}]

        with as_user(OPERATOR), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', side_effect=select):
            response = self.app.get('/api/scans/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual({item['id']: item['used_for_batch'] for item in response.json()['results']},
                         {photo.pk: True, frame.pk: False})
        self.assertEqual({item['id']: item['is_listed'] for item in response.json()['results']},
                         {photo.pk: True, frame.pk: False})

    def test_gallery_paginates_matching_listing_status_and_marks_expired_scans(self):
        now = timezone.now()
        photos = [
            DeviceScan.objects.create(device=self.mine, detected=True, image=f'scans/{index}.jpg', ml_confidence=0.9)
            for index in range(5)
        ]
        DeviceScan.objects.filter(pk=photos[2].pk).update(created_at=now - timedelta(hours=5))
        DeviceScan.objects.filter(pk=photos[1].pk).update(created_at=now - timedelta(days=1))

        def select(table, match, fields):
            if table == 'batch_listing_history':
                return []
            if table == 'products':
                return [
                    {'id': scan.pk, 'source_scan_id': scan.pk} for scan in (photos[0], photos[1], photos[3])
                    if scan.pk in match['source_scan_id']
                ]
            return [
                {'product_id': scan.pk, 'listing_status': 'ACTIVE', 'expires_at': expiry.isoformat()}
                for scan, expiry in ((photos[1], now + timedelta(days=1)), (photos[3], now - timedelta(seconds=1)))
                if scan.pk in match['product_id']
            ]

        with as_user(OPERATOR), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', side_effect=select), \
                mock.patch.object(device_views.timezone, 'now', return_value=now):
            listed = self.app.get('/api/scans/?listing=listed').json()
            first = self.app.get('/api/scans/?listing=not_listed&limit=2').json()
            second = self.app.get(f"/api/scans/?listing=not_listed&limit=2&before={first['next_before']}").json()

        self.assertEqual([item['id'] for item in listed['results']], [photos[3].pk, photos[1].pk])
        self.assertEqual([item['marketplace_status'] for item in listed['results']], ['EXPIRED', 'ACTIVE'])
        self.assertTrue(listed['results'][1]['listing_expired'])
        self.assertEqual([item['id'] for item in first['results']], [photos[4].pk, photos[2].pk])
        self.assertEqual([item['id'] for item in second['results']], [photos[0].pk])
        self.assertTrue(first['results'][1]['listing_expired'])
        self.assertTrue(second['results'][0]['used_for_batch'])
        self.assertIsNone(second['next_before'])

    def test_gallery_recognizes_scans_for_sold_cancelled_and_removed_batches(self):
        now = timezone.now()
        scans = [
            DeviceScan.objects.create(device=self.mine, operator_id=OPERATOR.id, product_id=product,
                                      source=source, detected=True, image='scans/photo.jpg', ml_confidence=0.9)
            for product, source in ((20, 'AUTO'), (21, 'PHONE'), (None, 'UPLOAD'), (22, 'MANUAL'))
        ]

        def select(table, match, fields):
            if table == 'products' and 'id' in match:
                return [
                    {'id': product, 'source_scan_id': 1000 + product, 'created_at': (now - timedelta(days=5)).isoformat()}
                    for product in (20, 21) if product in match['id']
                ]
            if table == 'marketplace_listings':
                return [{'product_id': 20, 'listing_status': 'SOLD'}, {'product_id': 21, 'listing_status': 'CANCELLED'}]
            if table == 'batch_listing_history':
                return [{'product_id': 22, 'source_scan_id': scans[2].id, 'listing_status': 'REMOVED'}]
            return []

        with as_user(OPERATOR), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', side_effect=select):
            listed = self.app.get('/api/scans/?listing=listed').json()['results']
            not_listed = self.app.get('/api/scans/?listing=not_listed').json()['results']

        self.assertFalse(not_listed)
        self.assertEqual({scan['id']: scan['marketplace_status'] for scan in listed},
                         dict(zip((scan.id for scan in scans), ('SOLD', 'CANCELLED', 'REMOVED', 'REMOVED'))))

    def test_batch_creation_requires_a_fresh_unused_scan_and_uses_the_server_deadline(self):
        scan = DeviceScan.objects.create(
            device=self.mine, operator_id=OPERATOR.id, detected=True, detected_crop='CARROT',
            image='scans/create.jpg', ml_confidence=0.94,
        )
        path = f'/api/scans/{scan.id}/create-batch/'
        deadline = scan.created_at + timedelta(hours=5)
        payload = {
            'quantity_kg': 10, 'base_price_per_kg': 25,
            'current_price_per_kg': 25, 'discount_percent': 0, 'freshness_status': 'GREEN',
            'freshness_percent': 90, 'predicted_shelf_life': 4, 'image_url': 'https://example.test/product.jpg',
            'operator_id': BUYER.id, 'scan_listing_deadline': '2099-01-01T01:00:00Z', 'is_listed': True,
        }
        with mock.patch.object(batch_creation, 'has_service_key', return_value=True), \
                mock.patch.object(batch_creation, 'gallery_listing_status', return_value=({}, {})) as listings, \
                mock.patch.object(batch_creation, 'supabase_insert', return_value={'id': 35}) as insert, \
                mock.patch.object(batch_creation.timezone, 'now') as clock:
            clock.return_value = deadline - timedelta(seconds=1)
            with as_user(BUYER):
                self.assertEqual(self.app.post(path, payload, format='json').status_code, 403)
            with as_user(OPERATOR):
                self.assertEqual(self.app.post(path, payload, format='json').status_code, 201)
                listings.return_value = ({scan.id: 35}, {35: 'SOLD'})
                reused = self.app.post(path, payload, format='json')
                self.assertEqual(reused.status_code, 400)
                self.assertIn('already linked', reused.json()['scan'])
                clock.return_value = deadline
                expired = self.app.post(path, payload, format='json')
                self.assertEqual(expired.status_code, 400)
                self.assertIn('This scan has expired.', expired.json()['scan'])
            insert.assert_called_once()
            self.assertEqual(insert.call_args.args[0], 'products')
            saved = insert.call_args.args[1]
            self.assertEqual(saved['scan_listing_deadline'], deadline.isoformat())
            self.assertEqual(saved['operator_id'], OPERATOR.id)
            self.assertEqual(saved['source_scan_id'], scan.id)
            self.assertEqual(saved['crop_type'], 'CARROT')
            self.assertFalse(saved['is_listed'])

    def test_listing_verification_uses_the_scan_clock_and_checks_batch_ownership(self):
        scan = DeviceScan.objects.create(
            device=self.mine, operator_id=OPERATOR.id, detected=True, detected_crop='CARROT', image='scans/list.jpg',
            ml_confidence=0.9,
        )
        product = {'id': 30, 'operator_id': OPERATOR.id, 'source_scan_id': scan.pk, 'crop_type': 'CARROT'}
        url = '/api/batches/30/verify-listing-scan/'

        def select(table, match, *args):
            return [product] if table == 'products' else []

        with mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', side_effect=select), \
                mock.patch.object(device_views, 'supabase_update') as update, \
                mock.patch.object(device_views.timezone, 'now') as clock:
            deadline = scan.created_at + timedelta(hours=5)
            clock.return_value = deadline - timedelta(seconds=1)
            with as_user(OPERATOR):
                self.assertEqual(self.app.post(url).status_code, 204)
                clock.return_value = deadline
                expired = self.app.post(url)
                self.assertEqual(expired.status_code, 400)
                self.assertEqual(expired.json(), {'scan': 'This scan has expired. Run a new scan to publish a listing.'})
            with as_user(ADMIN):
                self.assertEqual(self.app.post(url).status_code, 403)
            with as_user(BUYER):
                self.assertEqual(self.app.post(url).status_code, 403)
            update.assert_called_once_with('products', {'id': 30}, {'scan_listing_deadline': deadline.isoformat()})

    def test_admin_can_open_any_camera_and_its_history(self):
        with as_user(ADMIN):
            for path in (f'/api/devices/{self.theirs.id}/', f'/api/devices/{self.theirs.id}/scans/',
                         f'/api/devices/{self.theirs.id}/readings/', f'/api/devices/{self.theirs.id}/live/'):
                self.assertEqual(self.app.get(path).status_code, 200, path)

    def test_device_readings_can_be_filtered_to_a_report_window(self):
        from datetime import timedelta
        older = DeviceReading.objects.create(device=self.mine, temperature_c=20, humidity_rh=50)
        included = DeviceReading.objects.create(device=self.mine, temperature_c=24, humidity_rh=60)
        newer = DeviceReading.objects.create(device=self.mine, temperature_c=28, humidity_rh=70)
        now = timezone.now()
        DeviceReading.objects.filter(pk=older.pk).update(created_at=now - timedelta(days=2))
        DeviceReading.objects.filter(pk=included.pk).update(created_at=now - timedelta(hours=1))
        DeviceReading.objects.filter(pk=newer.pk).update(created_at=now + timedelta(hours=1))

        with as_user(ADMIN):
            response = self.app.get(
                f'/api/devices/{self.mine.id}/readings/?{urlencode({
                    "since": (now - timedelta(hours=2)).isoformat(),
                    "until": now.isoformat(),
                    "limit": 3000,
                })}',
            )
            invalid = self.app.get(f'/api/devices/{self.mine.id}/readings/?since=not-a-date')

        self.assertEqual(response.status_code, 200)
        self.assertEqual([reading['id'] for reading in response.json()], [included.id])
        self.assertEqual(invalid.status_code, 400)

    def test_daily_sensor_report_summarizes_manila_hours_and_checks_device_access(self):
        self.mine.kind = 'SENSOR'
        self.mine.save(update_fields=['kind'])
        self.theirs.kind = 'SENSOR'
        self.theirs.save(update_fields=['kind'])
        for timestamp, temp, humidity in (
            ('2026-04-01T15:59:59.999999+00:00', 34, 80),
            ('2026-04-01T16:00:00+00:00', 34, 80),
            ('2026-04-01T16:17:00+00:00', 35, 80),
            ('2026-04-02T05:45:00+00:00', 31, 55),
            ('2026-04-02T15:59:59.999999+00:00', 34, 80),
            ('2026-04-02T16:00:00+00:00', 34, 80),
        ):
            reading = DeviceReading.objects.create(device=self.mine, temperature_c=temp, humidity_rh=humidity, vpd_kpa='1.25')
            DeviceReading.objects.filter(pk=reading.pk).update(created_at=datetime.fromisoformat(timestamp))

        url = f'/api/devices/{self.mine.id}/daily-report/'
        params = {'date': '2026-04-02'}
        with as_user(OPERATOR):
            summary = self.app.get(url, params)
            download = self.app.get(url, {**params, 'details': '1'})
            other_sensor = self.app.get(f'/api/devices/{self.theirs.id}/daily-report/', {**params, 'details': '1'})
            self.assertEqual(other_sensor.status_code, 404)
            self.assertEqual(self.app.get(url, {'date': '2026-04-31'}).status_code, 400)
        with as_user(ADMIN):
            detail = self.app.get(url, {**params, 'details': '1'})
            empty = self.app.get(url, {'date': '2026-03-30'})

        self.assertEqual(summary.status_code, 200)
        self.assertEqual(summary.json(), {
            'heat_index_threshold_c': 42,
            'high_heat_index_hours': ['00:00', '23:00'],
            'readings': [
                {'time': '00:00:00', 'temperature_c': 34.0},
                {'time': '00:17:00', 'temperature_c': 35.0},
                {'time': '13:45:00', 'temperature_c': 31.0},
                {'time': '23:59:59', 'temperature_c': 34.0},
            ],
        })
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(download.status_code, 200)
        self.assertEqual(download.json(), detail.json())
        self.assertEqual(detail.json()['readings'][0], {
            'time': '00:00:00', 'temperature_c': 34.0, 'humidity_rh': 80.0, 'vpd_kpa': 1.25,
        })
        self.assertEqual(detail.json()['high_heat_index_hours'], ['00:00', '23:00'])
        self.assertEqual(empty.json()['readings'], [])
        self.assertEqual(empty.json()['high_heat_index_hours'], [])

    def test_admin_can_use_any_camera_but_not_remove_it(self):
        url = f'/api/devices/{self.theirs.id}/'
        with as_user(ADMIN):
            body = self.app.get(url).json()
            self.assertEqual((body['my_access'], body['can_operate'], body['can_manage']), ('admin', True, False))
            self.assertTrue(body['can_manage_sharing'])
            self.assertEqual(self.app.patch(url, {'name': 'Renamed'}, format='json').status_code, 200)
            self.assertEqual(self.app.post(url + 'scan-now/', {}, format='json').status_code, 202)
            self.assertEqual(self.app.post(url + 'command/', {'command': 'reboot'}, format='json').status_code, 200)
            # device reset/removal stays owner-only; sharing is available to the admin web page.
            self.assertEqual(self.app.delete(url).status_code, 403)
            self.assertEqual(self.app.post(url + 'command/', {'command': 'forget_wifi'}, format='json').status_code, 403)
            self.assertEqual(self.app.post(url + 'monitors/', {'email': 'a@b.co'}, format='json').status_code, 400)
            self.assertEqual(self.app.post('/api/devices/pairing/', {'name': 'x'}, format='json').status_code, 400)
        self.theirs.refresh_from_db()
        self.assertEqual(self.theirs.name, 'Renamed')
        self.assertTrue(Device.objects.filter(pk=self.theirs.pk).exists())

    def test_admin_can_pair_devices_to_two_stall_operators_and_see_both(self):
        second_operator_id = '33333333-3333-3333-3333-333333333333'
        profiles = {
            OPERATOR.id: {
                'id': OPERATOR.id, 'role': 'STALL_OPERATOR', 'is_verified': True, 'stall_number': '199', 'is_active': True,
            },
            second_operator_id: {
                'id': second_operator_id, 'role': 'STALL_OPERATOR', 'is_verified': True, 'stall_number': '76', 'is_active': True,
            },
        }

        with as_user(ADMIN), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select',
                side_effect=lambda table, match, _select: [profiles[match['id']]] if table == 'profiles' else []):
            pairings = []
            for operator_id, mac in (
                (OPERATOR.id, 'AA:BB:CC:DD:EE:91'),
                (second_operator_id, 'AA:BB:CC:DD:EE:76'),
            ):
                response = self.app.post('/api/devices/pairing/', {
                    'operator_id': operator_id, 'kind': 'SENSOR', 'name': f'Sensor {mac[-2:]}',
                }, format='json')
                self.assertEqual(response.status_code, 201, response.content)
                pairing = PairingCode.objects.get(code=response.json()['code'])
                self.assertEqual(pairing.operator_id, operator_id)
                self.assertEqual(pairing.stall_location, f"Stall {profiles[operator_id]['stall_number']}")
                self.assertEqual(
                    self.app.get(f"/api/devices/pairing/{pairing.code}/").status_code, 200,
                )
                pairings.append((pairing, mac))

            for pairing, mac in pairings:
                claimed = self.app.post('/api/devices/claim/', {
                    'code': pairing.code, 'mac': mac, 'kind': 'SENSOR', 'fw': '1.0',
                }, format='json')
                self.assertEqual(claimed.status_code, 201, claimed.content)

            devices = [
                device for device in self.app.get('/api/devices/').json()
                if device['name'].startswith('Sensor ')
            ]

        self.assertEqual(
            {(device['operator_id'], device['stall_location']) for device in devices},
            {(OPERATOR.id, 'Stall 199'), (second_operator_id, 'Stall 76')},
        )

    def test_admin_pairing_requires_an_active_stall_operator_target(self):
        with as_user(ADMIN), mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', return_value=[{
                    'id': OPERATOR.id, 'role': 'RESCUE_BUYER', 'stall_number': None, 'is_active': True,
                }]):
            response = self.app.post('/api/devices/pairing/', {
                'operator_id': OPERATOR.id, 'kind': 'CAMERA',
            }, format='json')

        self.assertEqual(response.status_code, 400)
        self.assertIn('active, verified stall operator', str(response.json()))

    def test_operator_cannot_choose_another_owner_for_pairing(self):
        other_id = '33333333-3333-3333-3333-333333333333'
        with as_user(OPERATOR):
            response = self.app.post('/api/devices/pairing/', {
                'operator_id': other_id, 'kind': 'CAMERA', 'stall_location': 'Stall 76',
            }, format='json')

        self.assertEqual(response.status_code, 201, response.content)
        pairing = PairingCode.objects.get(code=response.json()['code'])
        self.assertEqual(pairing.operator_id, OPERATOR.id)

    def test_buyers_still_have_no_access(self):
        with as_user(BUYER):
            self.assertEqual(self.app.get('/api/devices/').status_code, 403)


class MonitorsAndGalleryTests(TestCase):
    SECOND = SupabaseUser('44444444-4444-4444-4444-444444444444', 'second@example.com', 'STALL_OPERATOR', is_verified=True)

    def setUp(self):
        from datetime import timedelta
        from django.utils import timezone
        self.app = APIClient()
        self.app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        self.cam = Device.objects.create(operator_id=OPERATOR.id, name='Stall 1 Cam', mac='AA:BB:CC:DD:EE:01',
                                         device_token='token-one', product_id=7, ip='192.168.0.50')
        self.other = Device.objects.create(operator_id='33333333-3333-3333-3333-333333333333', name='Other Cam',
                                           mac='AA:BB:CC:DD:EE:02', device_token='token-two')
        kw = dict(crop_type='EGGPLANT', state='fresh', freshness_status='GREEN', ml_confidence=0.9,
                  image='scans/test.jpg')
        self.s1 = DeviceScan.objects.create(device=self.cam, **kw)
        self.s2 = DeviceScan.objects.create(device=self.cam, detected=False,
                                            **{**kw, 'state': 'none', 'image': ''})
        self.s3 = DeviceScan.objects.create(device=self.other, **kw)
        self.old = DeviceScan.objects.create(device=self.cam, **kw)
        DeviceScan.objects.filter(pk=self.old.pk).update(created_at=timezone.now() - timedelta(days=90))

    def lookup(self, person):
        return mock.patch('api.device_views.find_profile', return_value=person)

    def test_a_camera_works_with_only_its_owner_and_can_be_shared_with_one_person(self):
        person = {'id': self.SECOND.id, 'full_name': 'Second', 'email': 'second@example.com', 'role': 'STALL_OPERATOR', 'is_verified': True, 'is_active': True}
        third = {'id': '55555555-5555-5555-5555-555555555555', 'full_name': 'Third', 'email': 't@example.com', 'role': 'STALL_OPERATOR', 'is_verified': True, 'is_active': True}
        with as_user(OPERATOR):
            alone = self.app.get(f'/api/devices/{self.cam.id}/').json()
            # nobody is required to share it: no warning, the owner has full use
            self.assertEqual((alone['monitor_count'], alone['monitors_needed'], alone['ip'], alone['can_operate']),
                             (1, 0, '192.168.0.50', True))
            self.assertTrue(self.app.get(f'/api/devices/{self.cam.id}/monitors/').json()['ok'])
            with self.lookup(person):
                r = self.app.post(f'/api/devices/{self.cam.id}/monitors/', {'email': 'Second@Example.com'}, format='json')
            self.assertEqual(r.status_code, 201, r.content)
            self.assertEqual((r.json()['count'], r.json()['maximum']), (2, 2))
            # two people is the limit
            with self.lookup(third):
                r = self.app.post(f'/api/devices/{self.cam.id}/monitors/', {'email': 't@example.com'}, format='json')
            self.assertEqual(r.status_code, 400)
            self.assertIn('only one other stall operator', str(r.json()))
        self.assertEqual(DeviceMonitor.objects.count(), 1)

    def test_shared_person_can_use_the_camera_but_not_remove_or_share_it(self):
        DeviceMonitor.objects.create(device=self.cam, user_id=self.SECOND.id, email='second@example.com')
        url = f'/api/devices/{self.cam.id}/'
        with as_user(self.SECOND):
            self.assertEqual([d['id'] for d in self.app.get('/api/devices/').json()], [self.cam.id])
            body = self.app.get(url).json()
            self.assertEqual((body['my_access'], body['can_operate'], body['can_manage']), ('monitor', True, False))
            self.assertEqual(self.app.get(url + 'live/').status_code, 200)
            self.assertEqual(self.app.patch(url, {'name': 'Shared edit'}, format='json').status_code, 200)
            self.assertEqual(self.app.post(url + 'scan-now/', {}, format='json').status_code, 202)
            self.assertEqual(self.app.delete(url).status_code, 403)
            self.assertEqual(self.app.post(url + 'command/', {'command': 'forget_wifi'}, format='json').status_code, 403)
            self.assertEqual(self.app.post(url + 'monitors/', {'email': 'a@b.co'}, format='json').status_code, 403)
            self.assertEqual(self.app.get(f'/api/devices/{self.other.id}/').status_code, 404)

    def test_shared_person_can_leave_but_not_remove_others(self):
        third = SupabaseUser('55555555-5555-5555-5555-555555555555', 't@example.com', 'STALL_OPERATOR', is_verified=True)
        DeviceMonitor.objects.create(device=self.cam, user_id=self.SECOND.id)
        DeviceMonitor.objects.create(device=self.cam, user_id=third.id)
        base = f'/api/devices/{self.cam.id}/monitors/'
        with as_user(self.SECOND):
            self.assertEqual(self.app.delete(base + third.id + '/').status_code, 403)
            self.assertEqual(self.app.delete(base + self.SECOND.id + '/').status_code, 200)
        self.assertEqual(list(DeviceMonitor.objects.values_list('user_id', flat=True)), [third.id])

    def test_monitor_must_be_an_existing_stall_operator_and_not_the_owner(self):
        with as_user(OPERATOR):
            for person, text in ((None, 'No AgriResQ account'),
                                 ({'id': 'x', 'role': 'RESCUE_BUYER', 'email': 'b@b.co'}, 'stall operators'),
                                 ({'id': OPERATOR.id, 'role': 'STALL_OPERATOR', 'is_verified': True, 'email': 'op@example.com'},
                                  'already owns this device')):
                with self.lookup(person):
                    r = self.app.post(f'/api/devices/{self.cam.id}/monitors/', {'email': 'x@y.co'}, format='json')
                self.assertEqual(r.status_code, 400)
                self.assertIn(text, str(r.json()))
        self.assertEqual(DeviceMonitor.objects.count(), 0)

    def test_owner_can_share_sensor_and_admin_can_manage_access(self):
        sensor = Device.objects.create(
            operator_id=OPERATOR.id, name='Stall 199 DHT22', kind='SENSOR',
            mac='AA:BB:CC:DD:EE:19', device_token='sensor-199',
        )
        shared_operator = {
            'id': self.other.operator_id, 'full_name': 'Stall 76 Operator',
            'email': 'stall76@example.com', 'role': 'STALL_OPERATOR', 'is_verified': True, 'is_active': True,
            'stall_number': '76', 'is_active': True,
        }
        with as_user(OPERATOR), mock.patch.object(device_views, 'find_profile', return_value=shared_operator):
            shared = self.app.post(
                f'/api/devices/{sensor.id}/monitors/',
                {'email': shared_operator['email']}, format='json',
            )
        self.assertEqual(shared.status_code, 201, shared.content)
        self.assertEqual(shared.json()['monitors'][0]['stall_number'], '76')

        with as_user(ADMIN), mock.patch.object(device_views, 'find_profile', return_value=shared_operator):
            admin_list = self.app.get('/api/devices/').json()
            shared_sensor = next(item for item in admin_list if item['id'] == sensor.id)
            self.assertEqual(shared_sensor['shared_with'][0]['user_id'], self.other.operator_id)
            self.assertEqual(shared_sensor['shared_with'][0]['email'], shared_operator['email'])

            removed = self.app.delete(
                f'/api/devices/{sensor.id}/monitors/{self.other.operator_id}/',
            )
        self.assertEqual(removed.status_code, 200, removed.content)
        self.assertEqual(removed.json()['monitors'], [])

    def test_admin_can_share_camera_with_another_stall(self):
        shared_operator = {
            'id': self.other.operator_id, 'full_name': 'Stall 76 Operator',
            'email': 'stall76@example.com', 'role': 'STALL_OPERATOR', 'is_verified': True, 'is_active': True,
        }
        with as_user(ADMIN), mock.patch.object(device_views, 'find_profile', return_value=shared_operator):
            response = self.app.post(
                f'/api/devices/{self.cam.id}/monitors/',
                {'email': shared_operator['email']}, format='json',
            )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()['monitors'][0]['user_id'], self.other.operator_id)

        shared_user = SupabaseUser(self.other.operator_id, shared_operator['email'], 'STALL_OPERATOR', is_verified=True)
        with as_user(shared_user):
            devices = self.app.get('/api/devices/').json()
        self.assertIn(self.cam.id, {device['id'] for device in devices})

    def test_owner_can_remove_a_monitor(self):
        DeviceMonitor.objects.create(device=self.cam, user_id=self.SECOND.id)
        with as_user(OPERATOR):
            r = self.app.delete(f'/api/devices/{self.cam.id}/monitors/{self.SECOND.id}/')
        self.assertEqual(r.status_code, 200)
        self.assertEqual(DeviceMonitor.objects.count(), 0)

    def test_gallery_is_scoped_and_filterable(self):
        with as_user(OPERATOR):
            ids = {s['id'] for s in self.app.get('/api/scans/').json()['results']}
            only = self.app.get('/api/scans/?detected=1').json()['results']
            empty = self.app.get('/api/scans/?detected=0').json()['results']
        self.assertEqual(ids, {self.s1.id, self.old.id})
        self.assertTrue(all(s['detected'] for s in only))
        self.assertEqual(empty, [])
        with as_user(ADMIN):
            body = self.app.get('/api/scans/').json()
            self.assertEqual(len(body['results']), 3)
            self.assertEqual(body['results'][0]['device_name'] in ('Stall 1 Cam', 'Other Cam'), True)
            self.assertEqual(len(self.app.get(f'/api/scans/?device={self.other.id}').json()['results']), 1)

    def test_gallery_includes_unattached_phone_scans_for_the_operator_and_admin(self):
        phone_scan = DeviceScan.objects.create(
            operator_id=OPERATOR.id, source='PHONE', crop_type='EGGPLANT', state='fresh',
            freshness_status='GREEN', ml_confidence=0.9, image='scans/phone.jpg',
        )
        with as_user(OPERATOR):
            operator_ids = {s['id'] for s in self.app.get('/api/scans/').json()['results']}
        with as_user(ADMIN):
            admin_ids = {s['id'] for s in self.app.get('/api/scans/').json()['results']}

        self.assertIn(phone_scan.id, operator_ids)
        self.assertIn(phone_scan.id, admin_ids)
        self.assertIn(self.s3.id, admin_ids)
        self.assertNotIn(self.s3.id, operator_ids)

    def test_gallery_source_filter_separates_camera_and_photo_scans(self):
        phone_scan = DeviceScan.objects.create(
            operator_id=OPERATOR.id, source='PHONE', crop_type='EGGPLANT', state='fresh',
            freshness_status='GREEN', ml_confidence=0.9, image='scans/phone.jpg',
        )
        upload_scan = DeviceScan.objects.create(
            operator_id=OPERATOR.id, source='UPLOAD', crop_type='EGGPLANT', state='fresh',
            freshness_status='GREEN', ml_confidence=0.9, image='scans/upload.jpg',
        )
        with as_user(OPERATOR):
            cameras = self.app.get('/api/scans/?source=CAMERA').json()['results']
            photos = self.app.get('/api/scans/?source=PHOTO').json()['results']
            phones = self.app.get('/api/scans/?source=PHONE').json()['results']
            uploads = self.app.get('/api/scans/?source=UPLOAD').json()['results']
            invalid = self.app.get('/api/scans/?source=unknown')

        self.assertEqual({scan['id'] for scan in cameras}, {self.s1.id, self.old.id})
        self.assertEqual({scan['id'] for scan in photos}, {phone_scan.id, upload_scan.id})
        self.assertEqual([scan['id'] for scan in phones], [phone_scan.id])
        self.assertEqual([scan['id'] for scan in uploads], [upload_scan.id])
        self.assertEqual(invalid.status_code, 400)

    def test_gallery_pages(self):
        with as_user(ADMIN):
            first = self.app.get('/api/scans/?limit=2').json()
            self.assertEqual(len(first['results']), 2)
            rest = self.app.get(f"/api/scans/?limit=2&before={first['next_before']}").json()
        self.assertEqual(len(rest['results']), 1)

    def test_batch_photos_follow_the_camera_linked_to_the_batch(self):
        with as_user(ADMIN):
            ids = {s['id'] for s in self.app.get('/api/batches/7/photos/').json()}
            self.assertEqual(self.app.get('/api/batches/999/photos/').json(), [])
        self.assertEqual(ids, {self.s1.id, self.old.id})

    def test_old_pictures_are_pruned_but_corrected_ones_are_kept(self):
        from django.test import override_settings
        DeviceScan.objects.filter(pk=self.s1.pk).update(feedback_label='eggplant_fresh')
        DeviceScan.objects.filter(pk=self.s1.pk).update(created_at=self.old.created_at)
        with override_settings(SCAN_KEEP_PER_DEVICE=1, SCAN_KEEP_DAYS=30):
            removed = device_services.prune_scans()
        self.assertEqual(removed, 1)
        self.assertFalse(DeviceScan.objects.filter(pk=self.old.pk).exists())
        self.assertTrue(DeviceScan.objects.filter(pk=self.s1.pk).exists())


@mock.patch.object(device_views, 'pairing_operator_is_verified', return_value=True)
class SensorNodeTests(TestCase):
    """A plain ESP32 + DHT22 pairs like a camera and shows up with readings."""

    def test_sensor_node_pairs_reports_and_is_visible_to_admin(self, _verified):
        from django.utils import timezone
        from datetime import timedelta
        from .models import PairingCode
        PairingCode.objects.create(code='ABC234', operator_id=OPERATOR.id, name='Stall sensors', kind='SENSOR',
                                   crop_type='EGGPLANT', expires_at=timezone.now() + timedelta(minutes=10))
        node = APIClient()
        r = node.post('/api/devices/claim/', {'code': 'ABC234', 'mac': 'AA:BB:CC:DD:EE:77', 'fw': 'sensor-1.0.0',
                                              'kind': 'SENSOR', 'dht_pin': 4}, format='json')
        self.assertEqual(r.status_code, 201, r.content)
        node.credentials(HTTP_X_DEVICE_TOKEN=r.json()['device_token'])
        self.assertEqual(node.post('/api/devices/heartbeat/', {'rssi': -60}, format='json').status_code, 200)
        self.assertEqual(node.post('/api/devices/reading/', {'temperature_c': 31.4, 'humidity_rh': 71.0},
                                   format='json').status_code, 201)
        device = Device.objects.get()
        self.assertEqual((device.kind, device.dht_pin, device.auto_scan), ('SENSOR', 4, False))

        app = APIClient()
        app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        with as_user(ADMIN):
            body = app.get('/api/devices/').json()[0]
        self.assertEqual((body['kind'], body['online'], body['latest_reading']['temperature_c']), ('SENSOR', True, 31.4))
        self.assertTrue(body['ip'])

    def test_a_camera_claim_stays_a_camera(self, _verified):
        from django.utils import timezone
        from datetime import timedelta
        from .models import PairingCode
        PairingCode.objects.create(code='ZZZ234', operator_id=OPERATOR.id, crop_type='CARROT',
                                   expires_at=timezone.now() + timedelta(minutes=10))
        r = APIClient().post('/api/devices/claim/', {'code': 'ZZZ234', 'mac': 'AA:BB:CC:DD:EE:78'}, format='json')
        self.assertEqual(r.status_code, 201)
        self.assertEqual(Device.objects.get().kind, 'CAMERA')


class DhtConfigTests(TestCase):
    """Only the administrator configures the DHT22; a sensor node comes ready on GPIO 4 (D4)."""

    def setUp(self):
        self.app = APIClient()
        self.app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        self.sensor = Device.objects.create(operator_id=OPERATOR.id, name='Sensors', mac='AA:BB:CC:DD:EE:11',
                                            device_token='tok-s', kind='SENSOR', dht_pin=4)
        self.cam = Device.objects.create(operator_id=OPERATOR.id, name='Cam', mac='AA:BB:CC:DD:EE:12',
                                         device_token='tok-c', dht_pin=-1)

    def patch(self, device, body):
        return self.app.patch(f'/api/devices/{device.id}/', body, format='json')

    def test_operator_cannot_change_the_dht_pin_but_can_save_other_settings(self):
        with as_user(OPERATOR):
            self.assertEqual(self.patch(self.sensor, {'dht_pin': 5}).status_code, 403)
            self.assertEqual(self.patch(self.cam, {'dht_pin': 13}).status_code, 403)
            # a settings form that resends the unchanged pin still saves
            r = self.patch(self.sensor, {'name': 'Stall sensors', 'dht_pin': 4})
            self.assertEqual(r.status_code, 200, r.content)
        self.sensor.refresh_from_db()
        self.assertEqual((self.sensor.name, self.sensor.dht_pin), ('Stall sensors', 4))

    def test_admin_configures_the_pin_with_the_right_choices_per_board(self):
        with as_user(ADMIN):
            self.assertEqual(self.patch(self.cam, {'dht_pin': 13}).status_code, 200)
            self.assertEqual(self.patch(self.cam, {'dht_pin': 4}).status_code, 400)      # GPIO 4 is the camera's flash LED
            self.assertEqual(self.patch(self.sensor, {'dht_pin': 27}).status_code, 200)
            self.assertEqual(self.patch(self.sensor, {'dht_pin': 4}).status_code, 200)
            self.assertEqual(self.patch(self.sensor, {'dht_pin': 1}).status_code, 400)   # not a usable input pin
            self.assertEqual(self.patch(self.sensor, {'dht_pin': -1}).status_code, 200)  # switch the sensor off
        self.cam.refresh_from_db()
        self.assertEqual(self.cam.dht_pin, 13)


class StallConditionsTests(TestCase):
    def test_summary_reports_climate_vpd_and_what_it_does_to_each_crop(self):
        from decimal import Decimal
        from .models import DeviceReading
        dev = Device.objects.create(operator_id=OPERATOR.id, name='Sensors', mac='AA:BB:CC:DD:EE:31', device_token='tk31',
                                    kind='SENSOR', dht_pin=4)
        DeviceReading.objects.create(device=dev, temperature_c=Decimal('35'), humidity_rh=Decimal('60'))
        Device.objects.filter(pk=dev.pk).update(last_reading_at=timezone.now())
        app = APIClient()
        app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        for user in (OPERATOR, ADMIN):
            with as_user(user):
                body = app.get('/api/stall/conditions/').json()
            stall = [s for s in body['stalls'] if s['operator_id'] == OPERATOR.id][0]
            self.assertTrue(stall['measured'])
            self.assertEqual((stall['temperature_c'], stall['humidity_rh']), (35.0, 60.0))
            self.assertAlmostEqual(stall['vpd_kpa'], 2.25, delta=0.05)
            self.assertGreater(stall['aging']['EGGPLANT']['days_used_per_day'], 2.5)
            self.assertEqual(stall['aging']['EGGPLANT']['chu_per_hour'], 10.0)
        with as_user(BUYER):
            self.assertEqual(app.get('/api/stall/conditions/').status_code, 403)


class ReferenceEndpointTests(TestCase):
    def test_any_signed_in_user_can_read_the_evidence_and_parameters(self):
        app = APIClient()
        app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        with as_user(BUYER):
            body = app.get('/api/reference/shelf-life/').json()
        self.assertEqual(len(body['studies']), 7)
        self.assertTrue(all(s['url'].startswith('http') and s['citation'] for s in body['studies']))
        self.assertEqual(body['engine']['crops']['CARROT']['min_rh'], 75.0)
        self.assertEqual(body['engine']['crops']['EGGPLANT']['baseline_days_at_25c'], 5.0)
        self.assertEqual(APIClient().get('/api/reference/shelf-life/').status_code, 401)


class FreshnessAnalysisTests(TestCase):
    """The camera's ML verdicts over several scans, combined with the rules, and who may see what."""

    def setUp(self):
        self.app = APIClient()
        self.app.credentials(HTTP_AUTHORIZATION='Bearer test-session')
        self.cam = Device.objects.create(operator_id=OPERATOR.id, name='Cam', mac='AA:BB:CC:DD:EE:41', device_token='t41',
                                         product_id=7)
        self.product = {'id': 7, 'operator_id': OPERATOR.id, 'crop_type': 'EGGPLANT', 'freshness_status': 'AMBER',
                        'predicted_shelf_life': 2.4, 'freshness_percent': 48, 'is_listed': True, 'ml_confidence': 0.9}
        self.climate = {'latest_temp_c': 31.6, 'latest_humidity_rh': 70.6, 'latest_vpd_kpa': 1.4,
                        'chu_accumulated': 120.0, 'sensor_updated_at': '2026-10-27T11:00:00Z'}

    def scan(self, state, conf, minutes_ago=10, **kw):
        from datetime import timedelta
        status = {'fresh': 'GREEN', 'at-risk': 'AMBER', 'rotten': 'RED'}[state]
        s = DeviceScan.objects.create(device=self.cam, product_id=7, crop_type='EGGPLANT', state=state,
                                      freshness_status=status, ml_confidence=conf, **kw)
        DeviceScan.objects.filter(pk=s.pk).update(created_at=timezone.now() - timedelta(minutes=minutes_ago))
        return s

    def get(self, user, product=None):
        from . import device_views
        rows = {'products': [product or self.product], 'product_climate': [self.climate]}
        with as_user(user), \
                mock.patch.object(device_views, 'has_service_key', return_value=True), \
                mock.patch.object(device_views, 'supabase_select', side_effect=lambda t, m=None, **k: rows[t]):
            return self.app.get('/api/batches/7/analysis/')

    def test_several_agreeing_scans_give_a_high_trust_level(self):
        for i, c in enumerate((0.94, 0.9, 0.88)):
            self.scan('at-risk', c, minutes_ago=30 * (i + 1))
        body = self.get(OPERATOR).json()
        cam = body['camera']
        self.assertEqual((cam['state'], cam['scans'], cam['agreeing']), ('at-risk', 3, 3))
        self.assertAlmostEqual(cam['confidence'], 0.907, delta=0.01)
        self.assertEqual((body['level'], body['agreement']), ('HIGH', 'agree'))
        self.assertEqual(body['climate']['chu'], 120.0)             # the operator sees the heat units and VPD
        self.assertEqual(body['days_to_spoil'], 2.4)

    def test_a_split_camera_is_not_trusted(self):
        self.scan('at-risk', 0.9, 10)
        self.scan('fresh', 0.85, 20)
        self.scan('fresh', 0.8, 30)
        body = self.get(OPERATOR).json()
        self.assertEqual(body['camera']['state'], 'fresh')
        self.assertEqual(body['camera']['consistency'], 0.667)
        self.assertEqual(body['agreement'], 'rules_stricter')        # the camera sees good skin, heat used up the days
        self.assertEqual(body['level'], 'LOW')                        # 0.825 mean x 0.667 agree = 0.55: below the 0.6 trust floor

    def test_uncertain_scans_and_other_crops_do_not_count(self):
        self.scan('at-risk', 0.5, 10, low_confidence=True)
        self.scan('at-risk', 0.9, 20, detected=False)
        self.scan('at-risk', 0.9, 30, crop_mismatch=True)
        other_crop = self.scan('rotten', 0.99, 5, detected_crop='CUCUMBER')
        DeviceScan.objects.filter(pk=other_crop.pk).update(crop_type='CUCUMBER')
        body = self.get(OPERATOR).json()
        self.assertIsNone(body['camera'])
        self.assertEqual(body['level'], 'RULES_ONLY')

    def test_buyers_get_days_and_camera_confidence_but_no_sensor_data(self):
        self.scan('at-risk', 0.92, 10)
        self.scan('at-risk', 0.9, 20)
        body = self.get(BUYER).json()
        self.assertEqual(body['days_to_spoil'], 2.4)
        self.assertEqual(body['camera']['state'], 'at-risk')
        self.assertNotIn('climate', body)
        for secret in ('31.6', '70.6', '120.0', 'vpd', 'chu', 'humidity', 'temperature'):
            self.assertNotIn(secret, str(body).lower())

    def test_a_buyer_cannot_open_an_unlisted_batch(self):
        self.assertEqual(self.get(BUYER, dict(self.product, is_listed=False)).status_code, 404)
        self.assertEqual(self.get(ADMIN, dict(self.product, is_listed=False)).status_code, 200)

    def test_another_operator_gets_no_sensor_part_of_a_batch_they_do_not_own(self):
        other = SupabaseUser('66666666-6666-6666-6666-666666666666', 'o@example.com', 'STALL_OPERATOR', is_verified=True)
        self.assertNotIn('climate', self.get(other).json())


class ConsistencyOverrideTests(TestCase):
    """One noisy frame must not put a good batch on discount."""

    def test_a_single_unconfirmed_scan_does_not_change_the_status(self):
        from decimal import Decimal
        from . import device_services
        cam = Device.objects.create(operator_id='op-1', name='Cam', mac='AA:BB:CC:DD:EE:51', device_token='t51', product_id=7)
        product = {'id': 7, 'operator_id': 'op-1', 'crop_type': 'EGGPLANT', 'freshness_status': 'GREEN',
                   'predicted_shelf_life': 4.0}
        kw = dict(device=cam, product_id=7, crop_type='EGGPLANT', state='at-risk', freshness_status='AMBER',
                  days_to_spoil=Decimal('2'))
        weak = DeviceScan.objects.create(ml_confidence=0.7, **kw)
        with mock.patch.object(device_services, '_product', return_value=product), \
                mock.patch.object(device_services, 'supabase_update'), \
                mock.patch.object(device_services, '_apply') as apply:
            device_services.ml_override(cam, weak)
            apply.assert_not_called()                                     # 70 % and no second scan: wait
            DeviceScan.objects.create(ml_confidence=0.75, **kw)           # a second accepted scan agrees
            device_services.ml_override(cam, DeviceScan.objects.order_by('-pk').first())
            self.assertEqual(apply.call_args.args[2], 'AMBER')
            apply.reset_mock()
            DeviceScan.objects.all().delete()
            sure = DeviceScan.objects.create(ml_confidence=0.95, **kw)    # one very confident scan is enough
            device_services.ml_override(cam, sure)
            self.assertEqual(apply.call_args.args[2], 'AMBER')

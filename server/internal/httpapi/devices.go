package httpapi

import (
	"context"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/device"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/uid"
)

// ListDevices pages devices, optionally of one adult.
func (s *Server) ListDevices(_ context.Context, r api.ListDevicesRequestObject) (api.ListDevicesResponseObject, error) {
	repo := s.svc.Devices.Repo()
	all, err := repo.List()
	if r.Params.AccountId != nil {
		all, err = repo.ByAccount(*r.Params.AccountId)
	}
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	return api.ListDevices200JSONResponse{Items: mapAll(rows, toDevice), NextOffset: next}, nil
}

// device is a device not deleted.
func (s *Server) device(id uid.ID) (*device.Device, error) {
	d, err := s.svc.Devices.Repo().Get(id)
	if err == nil && d.DeletedAt != nil {
		err = errNotFound
	}
	return d, err
}

// GetDevice returns one device.
func (s *Server) GetDevice(_ context.Context, r api.GetDeviceRequestObject) (api.GetDeviceResponseObject, error) {
	d, err := s.device(r.DeviceId)
	if err != nil {
		return nil, err
	}
	return api.GetDevice200JSONResponse(toDevice(d)), nil
}

// ReplaceDevice renames, revokes or restores a device.
func (s *Server) ReplaceDevice(ctx context.Context, r api.ReplaceDeviceRequestObject) (api.ReplaceDeviceResponseObject, error) {
	d, err := s.device(r.DeviceId)
	if err != nil {
		return nil, err
	}
	d.Name = r.Body.Name
	switch revoke := or(r.Body.Revoked, d.RevokedAt != nil); {
	case revoke && d.RevokedAt == nil:
		now := time.Now().UTC()
		d.RevokedAt = &now
	case !revoke:
		d.RevokedAt = nil
	}
	if err := s.svc.Devices.Repo().Update(d, actor(ctx)); err != nil {
		return nil, err
	}
	what := "Updated device "
	if d.RevokedAt != nil {
		what = "Revoked device "
		if err := s.svc.Playback.EndDevice(d.ID); err != nil {
			return nil, err
		}
		if err := s.svc.Together.LeaveDevice(d.ID, nil); err != nil {
			return nil, err
		}
	}
	audit(ctx, what, logstore.Device.Of(d.ID, d.Name))
	return api.ReplaceDevice200JSONResponse(toDevice(d)), nil
}

// DeleteDevice signs a device out, as sign-out does, and removes it; its
// token stops working. The sign-out comes first so the device leaves Watch
// together before the delete removes its membership.
func (s *Server) DeleteDevice(ctx context.Context, r api.DeleteDeviceRequestObject) (api.DeleteDeviceResponseObject, error) {
	d, err := s.device(r.DeviceId)
	if err != nil {
		return nil, err
	}
	if err := s.signedOut(s.svc.Accounts.SignOutDevice(r.DeviceId)); err != nil {
		return nil, err
	}
	if err := s.svc.Devices.Repo().Delete(r.DeviceId); err != nil {
		return nil, err
	}
	audit(ctx, "Deleted device ", logstore.Device.Of(d.ID, d.Name))
	return api.DeleteDevice204Response{}, nil
}

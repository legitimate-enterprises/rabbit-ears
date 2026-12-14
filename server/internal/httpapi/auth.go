package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/logstore"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/service"
)

// signedIn answers a sign-in, listing the adult's households when they are
// in more than one.
func (s *Server) signedIn(sg *service.Signed) (api.SignInResult, error) {
	me, err := s.me(principal{device: sg.Device, account: sg.Adult, profile: sg.Adult})
	out := api.SignInResult{Token: sg.Token, Me: me}
	if err != nil {
		return out, err
	}
	hs, err := s.svc.Accounts.Repo().Households(sg.Adult)
	if err != nil || len(hs) < 2 {
		return out, err
	}
	choices := []api.HouseholdChoice{}
	for _, id := range hs {
		h, err := s.svc.Households.Repo().Get(id)
		if err != nil {
			return out, err
		}
		choices = append(choices, api.HouseholdChoice{Id: h.ID, Name: h.Name})
	}
	out.Households = &choices
	return out, nil
}

// SignOut revokes the calling device and clears its media cookies, which
// its revocation has already made worthless.
func (s *Server) SignOut(ctx context.Context, _ api.SignOutRequestObject) (api.SignOutResponseObject, error) {
	done, err := s.turnOn(ctx, caller(ctx).device.ID)
	if err != nil {
		return nil, err
	}
	defer done()
	if err := s.svc.Devices.Repo().Revoke(caller(ctx).device.ID, time.Now().UTC()); err != nil {
		return nil, err
	}
	if err := s.svc.Together.LeaveDevice(caller(ctx).device.ID, nil); err != nil {
		return nil, err
	}
	cs, err := mediaCookies(ctx, nil)
	if err != nil {
		return nil, err
	}
	return cs, s.svc.Playback.EndDevice(caller(ctx).device.ID)
}

// Setup is first run, taken only from the server's own network: until it is
// done, whoever reaches the port could make themselves admin.
func (s *Server) Setup(ctx context.Context, r api.SetupRequestObject) (api.SetupResponseObject, error) {
	if !fromHomeNetwork(ctx) {
		return nil, fail(http.StatusForbidden, api.ErrorCodeForbidden, "first run must be opened from a device on the server's own network")
	}
	b := r.Body
	sg, err := s.svc.Auth.Setup(b.ServerName, b.Name, string(b.Email), b.Password, b.DeviceName, string(b.Platform))
	if err != nil {
		return nil, err
	}
	res, err := s.signedIn(sg)
	return api.Setup201JSONResponse{SignedInJSONResponse: api.SignedInJSONResponse(res)}, err
}

// SignIn exchanges an adult's email and password for a device token.
func (s *Server) SignIn(ctx context.Context, r api.SignInRequestObject) (api.SignInResponseObject, error) {
	b := r.Body
	sg, err := s.svc.Auth.SignIn(service.SourceKey(clientIP(ctx)), string(b.Email), b.Password, b.DeviceName, string(b.Platform))
	if errors.Is(err, service.ErrUnauthenticated) {
		logstore.Log("auth").Warn("Failed sign-in for " + string(b.Email) + " on " + b.DeviceName)
	}
	if err != nil {
		return nil, err
	}
	res, err := s.signedIn(sg)
	return api.SignIn201JSONResponse{SignedInJSONResponse: api.SignedInJSONResponse(res)}, err
}

// GetJoin previews a join link for the Accept screen.
func (s *Server) GetJoin(ctx context.Context, r api.GetJoinRequestObject) (api.GetJoinResponseObject, error) {
	a, j, by, err := s.svc.Auth.PreviewJoin(service.SourceKey(clientIP(ctx)), r.Code)
	if err != nil {
		return nil, err
	}
	return api.GetJoin200JSONResponse{Name: a.Name, InvitedBy: optStr(by), ExpiresAt: j.ExpiresAt}, nil
}

// RequestPasswordReset mails a reset link, answering alike whether or not
// an account holds the email.
func (s *Server) RequestPasswordReset(ctx context.Context, r api.RequestPasswordResetRequestObject) (api.RequestPasswordResetResponseObject, error) {
	if err := s.svc.Auth.RequestReset(service.SourceKey(clientIP(ctx)), string(r.Body.Email)); err != nil {
		return nil, err
	}
	return api.RequestPasswordReset202Response{}, nil
}

// ResetPassword redeems a reset link and signs the device in.
func (s *Server) ResetPassword(ctx context.Context, r api.ResetPasswordRequestObject) (api.ResetPasswordResponseObject, error) {
	b := r.Body
	sg, out, err := s.svc.Auth.ResetPassword(service.SourceKey(clientIP(ctx)), r.Token, b.Password, b.DeviceName, string(b.Platform))
	if err := s.signedOut(out, err); err != nil {
		return nil, err
	}
	logstore.Msg("Reset the password of ", logstore.Profile.Of(sg.Adult.ID, sg.Adult.Name), " by a mailed link").Info(logstore.Log("auth"))
	res, err := s.signedIn(sg)
	return api.ResetPassword201JSONResponse{SignedInJSONResponse: api.SignedInJSONResponse(res)}, err
}

// ChangePassword replaces the password of the active adult and signs out
// their other devices.
func (s *Server) ChangePassword(ctx context.Context, r api.ChangePasswordRequestObject) (api.ChangePasswordResponseObject, error) {
	p := caller(ctx)
	if p.asKid() {
		return nil, errForbidden
	}
	return api.ChangePassword204Response{}, s.signedOut(s.svc.Auth.ChangePassword(service.SourceKey(clientIP(ctx)), p.device.ID, p.profile, r.Body.CurrentPassword, r.Body.NewPassword, actor(ctx)))
}

// AcceptJoin consumes a join link and signs the device in.
func (s *Server) AcceptJoin(ctx context.Context, r api.AcceptJoinRequestObject) (api.AcceptJoinResponseObject, error) {
	b := r.Body
	sg, err := s.svc.Auth.AcceptJoin(service.SourceKey(clientIP(ctx)), r.Code, b.Name, b.Password, b.DeviceName, string(b.Platform))
	if err != nil {
		return nil, err
	}
	res, err := s.signedIn(sg)
	return api.AcceptJoin201JSONResponse{SignedInJSONResponse: api.SignedInJSONResponse(res)}, err
}

// SetProfilePin sets or resets the PIN of the adult or a kid.
func (s *Server) SetProfilePin(ctx context.Context, r api.SetProfilePinRequestObject) (api.SetProfilePinResponseObject, error) {
	a, err := s.pinTarget(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	return api.SetProfilePin204Response{}, s.svc.Auth.SetPIN(a, r.Body.Pin, actor(ctx))
}

// ClearProfilePin removes a PIN.
func (s *Server) ClearProfilePin(ctx context.Context, r api.ClearProfilePinRequestObject) (api.ClearProfilePinResponseObject, error) {
	a, err := s.pinTarget(ctx, r.ProfileId)
	if err != nil {
		return nil, err
	}
	return api.ClearProfilePin204Response{}, s.svc.Auth.SetPIN(a, "", actor(ctx))
}

// UnlockProfile switches the device to a profile of its household. A kid
// may switch back to the adult, so only the household bounds it.
func (s *Server) UnlockProfile(ctx context.Context, r api.UnlockProfileRequestObject) (api.UnlockProfileResponseObject, error) {
	p := caller(ctx)
	a, err := s.svc.Accounts.Profile(p.device.HouseholdID, r.ProfileId)
	if err != nil {
		return nil, err
	}
	return api.UnlockProfile204Response{}, s.svc.Auth.Switch(p.device, a, r.Body.Pin)
}

// LockDevice holds the device at Who's watching until a profile is unlocked.
// Its playback ends and it leaves Watch together, as on sign-out.
func (s *Server) LockDevice(ctx context.Context, _ api.LockDeviceRequestObject) (api.LockDeviceResponseObject, error) {
	id := caller(ctx).device.ID
	if err := s.svc.Devices.Repo().Lock(id, time.Now().UTC()); err != nil {
		return nil, err
	}
	if err := s.svc.Together.LeaveDevice(id, nil); err != nil {
		return nil, err
	}
	return api.LockDevice204Response{}, s.svc.Playback.EndDevice(id)
}

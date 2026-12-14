package httpapi

import (
	"context"
	"errors"
	"time"

	"github.com/legitimate-enterprises/rabbit-ears/server/api"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/db"
	"github.com/legitimate-enterprises/rabbit-ears/server/internal/task"
)

func (s *Server) task(t *task.Task) (api.Task, error) {
	last, err := s.svc.Tasks.Repo().LastRun(t.ID)
	if errors.Is(err, db.ErrNotFound) {
		return toTask(t, nil), nil
	} else if err != nil {
		return api.Task{}, err
	}
	out := toTask(t, last)
	if last.Status == task.Running {
		out.LastRun.SecondsLeft = secondsLeft(s.svc.Tasks.Paces.Left(last.ID, time.Now()))
	}
	return out, nil
}

func taskFrom(in *api.TaskInput, t *task.Task) {
	t.Name, t.Kind, t.IntervalSeconds, t.Enabled, t.NextRunAt = in.Name, in.Kind, in.IntervalSeconds, or(in.Enabled, true), in.NextRunAt
}

// ListTasks pages tasks by name with their last run.
func (s *Server) ListTasks(_ context.Context, r api.ListTasksRequestObject) (api.ListTasksResponseObject, error) {
	all, err := s.svc.Tasks.Repo().List()
	if err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	rows, next := slicePage(all, limit, offset)
	out := api.ListTasks200JSONResponse{Items: []api.Task{}, NextOffset: next}
	for _, t := range rows {
		v, err := s.task(t)
		if err != nil {
			return nil, err
		}
		out.Items = append(out.Items, v)
	}
	return out, nil
}

// CreateTask adds a task.
func (s *Server) CreateTask(ctx context.Context, r api.CreateTaskRequestObject) (api.CreateTaskResponseObject, error) {
	var t task.Task
	taskFrom(r.Body, &t)
	if err := s.svc.Tasks.Repo().Create(&t, actor(ctx)); err != nil {
		return nil, err
	}
	return api.CreateTask201JSONResponse(toTask(&t, nil)), nil
}

// GetTask returns a task with its last run.
func (s *Server) GetTask(_ context.Context, r api.GetTaskRequestObject) (api.GetTaskResponseObject, error) {
	t, err := s.svc.Tasks.Repo().Get(r.TaskId)
	if err != nil {
		return nil, err
	}
	v, err := s.task(t)
	return api.GetTask200JSONResponse(v), err
}

// ReplaceTask rewrites a task's schedule.
func (s *Server) ReplaceTask(ctx context.Context, r api.ReplaceTaskRequestObject) (api.ReplaceTaskResponseObject, error) {
	t, err := s.svc.Tasks.Repo().Get(r.TaskId)
	if err != nil {
		return nil, err
	}
	taskFrom(r.Body, t)
	if err := s.svc.Tasks.Repo().Update(t, actor(ctx)); err != nil {
		return nil, err
	}
	v, err := s.task(t)
	return api.ReplaceTask200JSONResponse(v), err
}

// DeleteTask removes a task and its history.
func (s *Server) DeleteTask(_ context.Context, r api.DeleteTaskRequestObject) (api.DeleteTaskResponseObject, error) {
	return api.DeleteTask204Response{}, s.svc.Tasks.Repo().Delete(r.TaskId)
}

// ListTaskRuns pages a task's runs, newest first.
func (s *Server) ListTaskRuns(_ context.Context, r api.ListTaskRunsRequestObject) (api.ListTaskRunsResponseObject, error) {
	if _, err := s.svc.Tasks.Repo().Get(r.TaskId); err != nil {
		return nil, err
	}
	limit, offset := paging(r.Params.Limit, r.Params.Offset)
	all, err := s.svc.Tasks.Repo().History(&r.TaskId, offset+limit+1)
	if err != nil {
		return nil, err
	}
	rows, next := slicePage(all, limit, offset)
	return api.ListTaskRuns200JSONResponse{Items: mapAll(rows, toRun), NextOffset: next}, nil
}

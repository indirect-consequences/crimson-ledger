package shell

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
)

// registrar is the prefixed Registrar a module receives.
type registrar struct{ e *entry }

func (r registrar) Bind(name string, fn any) error      { return r.e.bind(name, fn, false) }
func (r registrar) BindAsync(name string, fn any) error { return r.e.bind(name, fn, true) }

func (r registrar) Push(channel string, raw []byte) error {
	if !channelPattern.MatchString(channel) {
		return fmt.Errorf("shell: %s: bad push channel %q", r.e.id, channel)
	}
	if !json.Valid(raw) {
		return fmt.Errorf("shell: %s: push %s: not a JSON value", r.e.id, channel)
	}
	r.e.sh.q.put(r.e.id, channel, append([]byte(nil), raw...))
	return nil
}

func (r registrar) Go(fn func()) {
	go r.e.guard("goroutine", fn)
}

// bind registers "<id>.<name>" with a recover() wrapper; a repeated full name is an error.
func (e *entry) bind(name string, fn any, async bool) error {
	if !bindingPattern.MatchString(name) {
		return fmt.Errorf("shell: %s: bad binding name %q", e.id, name)
	}
	full := e.id + "." + name
	wrapped, err := e.wrap(full, fn)
	if err != nil {
		return err
	}
	s := e.sh
	s.mu.Lock()
	taken := s.bound[full]
	s.mu.Unlock()
	if taken {
		return fmt.Errorf("shell: binding %s registered twice", full)
	}
	if async {
		err = s.win.BindAsync(full, wrapped)
	} else {
		err = s.win.Bind(full, wrapped)
	}
	if err != nil {
		return fmt.Errorf("shell: bind %s: %w", full, err)
	}
	s.mu.Lock()
	s.bound[full] = true
	e.bindings = append(e.bindings, name)
	s.mu.Unlock()
	return nil
}

var errorType = reflect.TypeOf((*error)(nil)).Elem()

// wrap returns a func of fn's exact type that recovers a panic: the module is marked Error and the caller gets zero
// results plus a generic error (never the panic text, which could carry data) when the func returns an error.
func (e *entry) wrap(full string, fn any) (any, error) {
	v := reflect.ValueOf(fn)
	if v.Kind() != reflect.Func || v.IsNil() {
		return nil, fmt.Errorf("shell: bind %s: not a func", full)
	}
	t := v.Type()
	return reflect.MakeFunc(t, func(in []reflect.Value) (out []reflect.Value) {
		defer func() {
			if r := recover(); r != nil {
				e.fail("binding "+full, fmt.Sprint(r))
				out = make([]reflect.Value, t.NumOut())
				for i := range out {
					out[i] = reflect.Zero(t.Out(i))
				}
				if n := t.NumOut(); n > 0 && t.Out(n-1) == errorType {
					err := errors.New(full + " failed with an internal error")
					out[n-1] = reflect.ValueOf(&err).Elem()
				}
			}
		}()
		if t.IsVariadic() {
			return v.CallSlice(in)
		}
		return v.Call(in)
	}).Interface(), nil
}

IF a AND (b OR NOT c) THEN
    x := -1 + -y * (-2); // foo
ELSIF a = 1
    AND b
THEN
    fb(in := a,
        q => b,
    );
ELSE
    ;
END_IF;
CASE st OF
    // first
    1, 2..5, E_State.Run:
        x REF= y; z S= s; IF s = 1 THEN RETURN; END_IF
    // second
    E_State#Stop:
        THIS^.foo();
        (* nested (* x *) 'a' *) s := 'it$'s ; if';

    -3: FOR i := 0 TO 10 BY 2 DO a[i] := p^.b^; END_FOR
ELSE
    REPEAT x := x + 1; UNTIL x >= 10 END_REPEAT;
END_CASE
__TRY
    a();
__CATCH(exc)
    b();
__ENDTRY
x := foo(
    a,
    bar(
        1
));
.g := %QX0.1 OR fb.Final;
lbl:
JMP lbl;

includes("third_party/nugget")

target("{{projectName}}", function()
    set_kind("binary")
    add_rules("nugget")
    add_files("*.c")
end)

target("{{projectName}}.ps-exe", function()
    add_deps("{{projectName}}")
    add_rules("ps-exe")
end)
